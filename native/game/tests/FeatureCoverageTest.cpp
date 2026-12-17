#include "NativeGameComponents.h"
#include "NativeGameJsonCodec.h"
#include "NativeGameReflection.h"
#include "NativeGameTypes.h"
#include "core/Session.h"
#include "document/Document.h"
#include <algorithm>
#include <array>
#include <cmath>
#include <iostream>
#include <map>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <type_traits>
#include <variant>
#include <vector>

using namespace nodetool::game;
using namespace nodetool::game::schema;
using namespace nodetool::game::schema::components;
using namespace nodetool::game::schema::reflect;

namespace {

void require(bool condition, const std::string &message) {
  if (!condition) {
    throw std::runtime_error(message);
  }
}

std::string joinList(const std::vector<std::string> &items) {
  std::ostringstream out;
  for (std::size_t i = 0; i < items.size(); ++i) {
    if (i > 0) {
      out << ", ";
    }
    out << items[i];
  }
  return out.str();
}

void normalizeFrameGeneration(Json &frame, std::int64_t targetGeneration) {
  frame["generation"] = targetGeneration;
  for (const auto *arrayField : {"hostRequests", "presentationEvents", "music"}) {
    if (frame.contains(arrayField) && frame.at(arrayField).is_array()) {
      for (auto &item : frame.at(arrayField)) {
        if (item.is_object() && item.contains("generation")) {
          item["generation"] = targetGeneration;
        }
      }
    }
  }
}

// ============================================================================
// 1. Compile-Time Component Typelist & Reflection Meta-Guards
// ============================================================================

template <typename T> struct HasComponentCoverage : std::false_type {};

// 3D authored component types
template <> struct HasComponentCoverage<NativeGameTransform> : std::true_type {};
template <> struct HasComponentCoverage<NativeGameBody> : std::true_type {};
template <> struct HasComponentCoverage<NativeGameCollider> : std::true_type {};
template <> struct HasComponentCoverage<NativeGameCharacter> : std::true_type {};
template <> struct HasComponentCoverage<NativeGameVisual> : std::true_type {};
template <> struct HasComponentCoverage<NativeGameCamera3D> : std::true_type {};
template <> struct HasComponentCoverage<NativeGameAnimator3D> : std::true_type {};
template <> struct HasComponentCoverage<NativeGameLight3D> : std::true_type {};
template <> struct HasComponentCoverage<NativeGameDecal3D> : std::true_type {};
template <> struct HasComponentCoverage<NativeGameParticles> : std::true_type {};

// 2D authored component types
template <> struct HasComponentCoverage<NativeGame2dTransform> : std::true_type {};
template <> struct HasComponentCoverage<NativeGame2dEntityBody2d> : std::true_type {};
template <> struct HasComponentCoverage<NativeGame2dEntityCollider2d> : std::true_type {};
template <> struct HasComponentCoverage<NativeGame2dEntitySprite> : std::true_type {};
template <> struct HasComponentCoverage<NativeGame2dEntityAnimator> : std::true_type {};
template <> struct HasComponentCoverage<NativeGame2dEntityTilemap> : std::true_type {};
template <> struct HasComponentCoverage<NativeGame2dEntityCamera2d> : std::true_type {};
template <> struct HasComponentCoverage<NativeGame2dEntityLight2d> : std::true_type {};

// Shared authored component types
template <> struct HasComponentCoverage<NativeGameGameplay> : std::true_type {};

template <typename... Ts> constexpr bool allTypeListCovered(TypeList<Ts...>) noexcept {
  return (HasComponentCoverage<Ts>::value && ...);
}

static_assert(allTypeListCovered(AuthoredComponent3DTypes{}),
              "A type in AuthoredComponent3DTypes lacks a HasComponentCoverage specialization and "
              "test coverage in FeatureCoverageTest.cpp");
static_assert(allTypeListCovered(AuthoredComponent2DTypes{}),
              "A type in AuthoredComponent2DTypes lacks a HasComponentCoverage specialization and "
              "test coverage in FeatureCoverageTest.cpp");
static_assert(allTypeListCovered(AuthoredComponentList{}),
              "A type in AuthoredComponentList lacks a HasComponentCoverage specialization and "
              "test coverage in FeatureCoverageTest.cpp");

constexpr bool verifyComponentReflectionConstexpr() noexcept {
  for (const auto &desc : allAuthoredComponents()) {
    if (desc.key.empty() || desc.displayName.empty()) {
      return false;
    }
    const bool inspectable = hasFlag(desc.flags, ComponentFlags::Inspectable);
    if (inspectable && desc.reflectionKind == ReflectionTarget::None) {
      return false;
    }
    if (desc.reflectionKind == ReflectionTarget::Struct) {
      const auto meta = findStructMeta(desc.reflectionName);
      if (!meta.has_value() || meta->fields.empty()) {
        return false;
      }
    } else if (desc.reflectionKind == ReflectionTarget::Variant) {
      const auto meta = findVariantMeta(desc.reflectionName);
      if (!meta.has_value() || meta->options.empty()) {
        return false;
      }
      bool defaultMatched = desc.defaultVariant.empty();
      for (const auto &opt : meta->options) {
        const auto optStruct = findStructMeta(opt.structName);
        if (!optStruct.has_value() || optStruct->fields.empty()) {
          return false;
        }
        for (const auto disc : opt.discriminatorValues) {
          if (disc == desc.defaultVariant) {
            defaultMatched = true;
          }
        }
      }
      if (!defaultMatched) {
        return false;
      }
    }
  }
  return true;
}

static_assert(verifyComponentReflectionConstexpr(),
              "One or more authored components in NativeGameComponents.h failed constexpr "
              "StructMeta/VariantMeta resolution");

void verifyAllComponentDescriptorsAtRuntime() {
  std::vector<std::string> failures;
  for (const auto &desc : allAuthoredComponents()) {
    const std::string label = std::string(desc.displayName) + " (" + std::string(desc.key) + ")";
    if (desc.key.empty() || desc.displayName.empty()) {
      failures.push_back(label + ": empty key or displayName");
      continue;
    }
    const bool inspectable = hasFlag(desc.flags, ComponentFlags::Inspectable);
    if (inspectable && desc.reflectionKind == ReflectionTarget::None) {
      failures.push_back(label + ": Inspectable component has ReflectionTarget::None");
      continue;
    }
    if (desc.reflectionKind == ReflectionTarget::Struct) {
      const auto meta = findStructMeta(desc.reflectionName);
      if (!meta.has_value() || meta->fields.empty()) {
        failures.push_back(label + ": missing or empty StructMeta '" +
                           std::string(desc.reflectionName) + "'");
      }
    } else if (desc.reflectionKind == ReflectionTarget::Variant) {
      const auto meta = findVariantMeta(desc.reflectionName);
      if (!meta.has_value() || meta->options.empty()) {
        failures.push_back(label + ": missing or empty VariantMeta '" +
                           std::string(desc.reflectionName) + "'");
        continue;
      }
      bool defaultMatched = false;
      for (const auto &opt : meta->options) {
        const auto optStruct = findStructMeta(opt.structName);
        if (!optStruct.has_value() || optStruct->fields.empty()) {
          failures.push_back(label + ": VariantOptionMeta struct '" + std::string(opt.structName) +
                             "' failed StructMeta resolution");
        }
        for (const auto disc : opt.discriminatorValues) {
          if (disc == desc.defaultVariant) {
            defaultMatched = true;
          }
        }
      }
      if (!desc.defaultVariant.empty() && !defaultMatched) {
        failures.push_back(label + ": defaultVariant '" + std::string(desc.defaultVariant) +
                           "' not present in VariantMeta discriminators");
      }
    }
  }
  require(failures.empty(),
          "Authored component reflection verification failed: " + joinList(failures));
}

// ============================================================================
// 2. Script Command Coverage Helpers (3D & 2D)
// ============================================================================

std::vector<Json> make3dTick0Commands() {
  return {
      Json{{"kind", "spawn"},
           {"entity", {{"id", "spawned3d"}, {"transform", {{"position", {5.0, 0.0, 0.0}}}}}}},
      Json{{"kind", "despawn"}, {"entityId", "ephemeral3d"}},
      Json{{"kind", "setPosition"}, {"entityId", "dynBody"}, {"position", {2.0, 3.0, 0.0}}},
      Json{{"kind", "setVelocity"}, {"entityId", "dynBody"}, {"velocity", {1.0, 0.0, 0.0}}},
      Json{{"kind", "applyImpulse"}, {"entityId", "dynBody"}, {"impulse", {0.0, 2.0, 0.0}}},
      Json{{"kind", "move"},
           {"entityId", "heroChar"},
           {"direction", {1.0, 0.0, 0.0}},
           {"jump", false}},
      Json{{"kind", "emit"},
           {"name", "featurePing3d"},
           {"data", {{"ok", true}}},
           {"entityId", "heroChar"}},
      Json{{"kind", "query"},
           {"queryId", "ray3d"},
           {"origin", {0.0, 2.0, 0.0}},
           {"direction", {0.0, -1.0, 0.0}},
           {"maxDistance", 10.0}},
      Json{{"kind", "score"}, {"amount", 10.0}},
      Json{{"kind", "health"}, {"entityId", "heroChar"}, {"amount", -15.0}},
      Json{{"kind", "audio"},
           {"id", "voice3d"},
           {"assetId", "sfxAudio"},
           {"entityId", "heroChar"},
           {"volume", 0.5},
           {"loop", false},
           {"bus", "sfx"},
           {"music", false}},
      Json{{"kind", "stopAudio"}, {"voiceId", "voice3d"}},
      Json{{"kind", "particles"},
           {"entityId", "particleHost"},
           {"count", 4},
           {"position", {0.0, 1.0, 0.0}}},
      Json{{"kind", "save"}, {"scope", "progress"}, {"slot", "slot3d"}, {"data", {{"step", 1}}}},
      Json{{"kind", "load"}, {"scope", "settings"}, {"slot", "slot3d"}},
      Json{{"kind", "ui"}, {"id", "statusText"}, {"text", "tick1"}},
      Json{{"kind", "emitParticles"},
           {"entityId", "particleHost"},
           {"emitter", "spark"},
           {"count", 3}},
      Json{{"kind", "setVisual"}, {"entityId", "visualAnchor"}, {"rotation", {0.0, 0.0, 0.0, 1.0}}},
  };
}

std::vector<Json> make3dTick1Commands() {
  return {
      Json{{"kind", "transition"}, {"sceneId", "sceneB"}},
  };
}

std::vector<Json> make2dTick0Commands() {
  return {
      Json{{"kind", "spawn"},
           {"entity", {{"id", "spawned2d"}, {"transform", {{"x", 4.0}, {"y", 1.0}}}}}},
      Json{{"kind", "despawn"}, {"entityId", "ephemeral2d"}},
      Json{{"kind", "playAnimation"}, {"entityId", "actor2d"}, {"clip", "walk"}},
      Json{{"kind", "setVisual"},
           {"entityId", "actor2d"},
           {"visual", {{"tint", "#ff8800"}, {"opacity", 0.8}, {"flipX", true}}}},
      Json{
          {"kind", "setPosition"}, {"entityId", "actor2d"}, {"position", {{"x", 1.0}, {"y", 2.0}}}},
      Json{
          {"kind", "setVelocity"}, {"entityId", "actor2d"}, {"velocity", {{"x", 2.0}, {"y", 0.0}}}},
      Json{{"kind", "move"}, {"entityId", "actor2d"}, {"direction", {{"x", 1.0}, {"y", 0.0}}}},
      Json{{"kind", "emit"},
           {"name", "featurePing2d"},
           {"data", {{"ok", true}}},
           {"entityId", "actor2d"}},
      Json{{"kind", "query"},
           {"queryId", "ray2d"},
           {"origin", {{"x", 0.0}, {"y", 2.0}}},
           {"direction", {{"x", 0.0}, {"y", -1.0}}},
           {"maxDistance", 10.0}},
      Json{{"kind", "score"}, {"amount", 12.0}},
      Json{{"kind", "health"}, {"entityId", "actor2d"}, {"amount", -20.0}},
      Json{{"kind", "audio"},
           {"id", "voice2d"},
           {"assetId", "sfxAudio2d"},
           {"entityId", "actor2d"},
           {"volume", 0.5},
           {"loop", false},
           {"bus", "sfx"},
           {"music", false}},
      Json{{"kind", "stopAudio"}, {"voiceId", "voice2d"}},
      Json{{"kind", "particles"},
           {"entityId", "actor2d"},
           {"count", 4},
           {"position", {{"x", 0.0}, {"y", 1.0}}}},
      Json{{"kind", "save"}, {"scope", "progress"}, {"slot", "slot2d"}, {"data", {{"step", 1}}}},
      Json{{"kind", "load"}, {"scope", "settings"}, {"slot", "slot2d"}},
  };
}

std::vector<Json> make2dTick1Commands() {
  return {
      Json{{"kind", "transition"}, {"sceneId", "sceneB"}},
  };
}

std::string jsonToLuauLiteral(const Json &value) {
  if (value.is_null()) {
    return "ctx.null";
  }
  if (value.is_boolean()) {
    return value.get<bool>() ? "true" : "false";
  }
  if (value.is_number()) {
    return value.dump();
  }
  if (value.is_string()) {
    return value.dump();
  }
  if (value.is_array()) {
    if (value.empty()) {
      return "ctx.array()";
    }
    std::string out = "{";
    for (std::size_t i = 0; i < value.size(); ++i) {
      if (i > 0) {
        out += ",";
      }
      out += jsonToLuauLiteral(value[i]);
    }
    out += "}";
    return out;
  }
  if (value.is_object()) {
    if (value.empty()) {
      return "ctx.object()";
    }
    std::string out = "{";
    bool first = true;
    for (const auto &[key, val] : value.items()) {
      if (!first) {
        out += ",";
      }
      first = false;
      out += "[" + Json(key).dump() + "]=" + jsonToLuauLiteral(val);
    }
    out += "}";
    return out;
  }
  return "nil";
}

std::string buildDriverScriptSource(const std::vector<Json> &tick0,
                                    const std::vector<Json> &tick1) {
  Json arr0 = Json::array();
  for (const auto &cmd : tick0) {
    arr0.push_back(cmd);
  }
  Json arr1 = Json::array();
  for (const auto &cmd : tick1) {
    arr1.push_back(cmd);
  }
  return "return function(ctx) if ctx.tick == 0 then return { commands = " +
         jsonToLuauLiteral(arr0) +
         " } elseif ctx.tick == 1 then return { commands = " + jsonToLuauLiteral(arr1) +
         " } else return { commands = ctx.array() } end end";
}

void verifyScriptCommandCoverage(std::string_view variantName, const std::vector<Json> &allCommands,
                                 bool is2D) {
  const auto meta = findVariantMeta(variantName);
  require(meta.has_value() && !meta->options.empty(),
          "Missing VariantMeta for " + std::string(variantName));

  std::set<std::string> exercisedKinds;
  for (const auto &cmd : allCommands) {
    require(cmd.contains("kind") && cmd.at("kind").is_string(),
            "Test command missing string 'kind'");
    const std::string kind = cmd.at("kind").get<std::string>();
    exercisedKinds.insert(kind);

    if (is2D) {
      const auto parsed = fromJson_NativeGame2dScriptCommand(cmd);
      require(!std::holds_alternative<OpaqueJson>(parsed),
              "2D script command '" + kind + "' fell back to OpaqueJson");
      require(toJson_NativeGame2dScriptCommand(parsed) == cmd,
              "2D script command '" + kind + "' failed typed JSON round-trip");
    } else {
      const auto parsed = fromJson_NativeGameScriptCommand(cmd);
      require(!std::holds_alternative<OpaqueJson>(parsed),
              "3D script command '" + kind + "' fell back to OpaqueJson");
      require(toJson_NativeGameScriptCommand(parsed) == cmd,
              "3D script command '" + kind + "' failed typed JSON round-trip");
    }
  }

  std::vector<std::string> missingKinds;
  for (const auto &opt : meta->options) {
    require(!opt.discriminatorValues.empty(), std::string(variantName) + " option '" +
                                                  std::string(opt.structName) +
                                                  "' has no discriminator values");
    for (const auto disc : opt.discriminatorValues) {
      const std::string kind(disc);
      if (!exercisedKinds.contains(kind)) {
        missingKinds.push_back(kind);
      }
    }
  }

  require(missingKinds.empty(), "Uncovered script command kinds in " + std::string(variantName) +
                                    ": " + joinList(missingKinds));
}

// ============================================================================
// 3. Component & Variant Option Coverage Accounting
// ============================================================================

bool entityHasComponent(const Json &entity, const ComponentDescriptor &desc) {
  const std::string key(desc.key);
  if (!entity.contains(key)) {
    return false;
  }
  const auto &val = entity.at(key);
  if (val.is_null()) {
    return false;
  }
  if (desc.id == AuthoredComponentId::Props) {
    return val.is_object() && !val.empty();
  }
  if (desc.id == AuthoredComponentId::AssetRefs || desc.id == AuthoredComponentId::Behaviors) {
    return val.is_array() && !val.empty();
  }
  if (desc.id == AuthoredComponentId::PrefabInstance) {
    return val.is_string() && !val.get<std::string>().empty();
  }
  return true;
}

void collectCoveredComponents(const Json &entities, bool is2D,
                              std::set<AuthoredComponentId> &coveredIds,
                              std::set<std::string> &coveredVariants) {
  for (const auto &desc : allAuthoredComponents()) {
    const bool is3dOnly = hasFlag(desc.flags, ComponentFlags::Dim3D);
    const bool is2dOnly = hasFlag(desc.flags, ComponentFlags::Dim2D);
    if (is2D && is3dOnly) {
      continue;
    }
    if (!is2D && is2dOnly) {
      continue;
    }
    for (const auto &entity : entities) {
      if (!entityHasComponent(entity, desc)) {
        continue;
      }
      coveredIds.insert(desc.id);
      if (desc.reflectionKind == ReflectionTarget::Variant) {
        const auto vmeta = findVariantMeta(desc.reflectionName);
        if (vmeta.has_value() && !vmeta->discriminatorField.empty()) {
          const auto &compVal = entity.at(std::string(desc.key));
          const std::string discField(vmeta->discriminatorField);
          if (compVal.is_object() && compVal.contains(discField) &&
              compVal.at(discField).is_string()) {
            coveredVariants.insert(std::string(desc.key) + ":" +
                                   compVal.at(discField).get<std::string>());
          }
        }
      }
    }
  }
}

void verifyFullComponentAndVariantCoverage(const std::set<AuthoredComponentId> &coveredIds,
                                           const std::set<std::string> &coveredVariants) {
  std::vector<std::string> uncovered;
  for (const auto &desc : allAuthoredComponents()) {
    if (!coveredIds.contains(desc.id)) {
      uncovered.push_back(std::string(desc.displayName) + " (" + std::string(desc.key) + ")");
    }
    if (desc.reflectionKind == ReflectionTarget::Variant) {
      const auto vmeta = findVariantMeta(desc.reflectionName);
      require(vmeta.has_value(), "Missing VariantMeta for " + std::string(desc.reflectionName));
      for (const auto &opt : vmeta->options) {
        for (const auto disc : opt.discriminatorValues) {
          const std::string tag = std::string(desc.key) + ":" + std::string(disc);
          if (!coveredVariants.contains(tag)) {
            uncovered.push_back(tag);
          }
        }
      }
    }
  }
  require(uncovered.empty(),
          "Uncovered authored components or variant options: " + joinList(uncovered));
}

// ============================================================================
// 4. All-in-One 3D & 2D Feature Scene Builders
// ============================================================================

Json make3dFeatureDocument(const std::string &driverSource) {
  const std::string digestA(64, 'a');
  const std::string digestB(64, 'b');
  const std::string digestC(64, 'c');

  return Json{
      {"engine", "native-cpp-1"},
      {"schemaVersion", 4},
      {"dimension", "3d"},
      {"id", "feature-coverage-3d"},
      {"title", "All-in-One 3D Feature Scene"},
      {"initialSceneId", "sceneA"},
      {"presentation", {{"aspectRatio", 16.0 / 9.0}, {"hudWidth", 1280}, {"hudHeight", 720}}},
      {"multiplayer", {{"enabled", true}, {"maxPlayers", 4}, {"snapshotRate", 20}}},
      {"physicsMaterials",
       Json::array({{{"id", "defaultMat"}, {"friction", 0.5}, {"restitution", 0.1}}})},
      {"touchControls",
       {{"enabled", false},
        {"layout", "twin_stick"},
        {"deadzone", 0.1},
        {"lookSensitivity", 1.0}}},
      {"ui",
       {{"nodes", Json::array({{{"kind", "text"}, {"id", "statusText"}, {"text", "ready"}}})}}},
      {"assets", Json::array({
                     {{"id", "meshModel"},
                      {"kind", "model"},
                      {"path", "models/actor.glb"},
                      {"size", 16},
                      {"digest", digestA}},
                     {{"id", "decalTex"},
                      {"kind", "image"},
                      {"path", "textures/decal.png"},
                      {"size", 16},
                      {"digest", digestB}},
                     {{"id", "sfxAudio"},
                      {"kind", "audio"},
                      {"path", "audio/sfx.wav"},
                      {"size", 16},
                      {"digest", digestC}},
                 })},
      {"prefabs", Json::array({{
                      {"id", "propPrefab"},
                      {"entities", Json::array({{
                                       {"id", "part"},
                                       {"name", "PrefabPart"},
                                       {"transform",
                                        {{"position", {0.0, 0.5, 0.0}},
                                         {"rotation", {0.0, 0.0, 0.0, 1.0}},
                                         {"scale", {1.0, 1.0, 1.0}}}},
                                       {"visual", {{"kind", "primitive"}, {"shape", "sphere"}}},
                                       {"props", {{"role", "prefabPart"}}},
                                       {"assetIds", Json::array({"sfxAudio"})},
                                   }})},
                  }})},
      {"scripts",
       Json::array({{{"id", "driver3d"}, {"language", "luau"}, {"source", driverSource}}})},
      {"scenes",
       Json::array({
           {
               {"id", "sceneA"},
               {"activeCameraId", "mainCam"},
               {"joints",
                Json::array({{{"id", "hingeA"},
                              {"kind", "hinge"},
                              {"entityA", "compoundCrate"},
                              {"entityB", "floorBox"},
                              {"anchorA", {0.0, 0.0, 0.0}},
                              {"anchorB", {0.0, 1.0, 0.0}},
                              {"axisA", {0.0, 1.0, 0.0}},
                              {"axisB", {0.0, 1.0, 0.0}},
                              {"minAngle", -1.5},
                              {"maxAngle", 1.5}}})},
               {"environment",
                {{"background", "#202838"},
                 {"ambient", {{"color", "#ffffff"}, {"intensity", 0.5}}},
                 {"shadows", {{"enabled", true}, {"mapSize", 1024}, {"extent", 30.0}}},
                 {"sky", {{"kind", "procedural"}, {"sunEntityId", "sunLight"}}},
                 {"postProcessing",
                  {{"enabled", true},
                   {"exposure", 1.0},
                   {"toneMapping", "agx"},
                   {"antialias", "smaa"}}}}},
               {"entities",
                Json::array({
                    {{"id", "floorBox"},
                     {"name", "FloorBox"},
                     {"transform", {{"position", {0.0, -0.5, 0.0}}}},
                     {"body", {{"type", "static"}}},
                     {"collider", {{"shape", "box"}, {"halfExtents", {20.0, 0.5, 20.0}}}},
                     {"visual", {{"kind", "primitive"}, {"shape", "box"}}}},
                    {{"id", "dynBody"},
                     {"name", "DynamicSphere"},
                     {"transform", {{"position", {0.0, 2.0, 0.0}}}},
                     {"body", {{"type", "dynamic"}, {"mass", 2.0}, {"velocity", {0.0, 0.0, 0.0}}}},
                     {"collider", {{"shape", "sphere"}, {"radius", 0.5}}},
                     {"visual", {{"kind", "primitive"}, {"shape", "sphere"}}}},
                    {{"id", "heroChar"},
                     {"name", "HeroCharacter"},
                     {"transform", {{"position", {2.0, 1.0, 0.0}}}},
                     {"character",
                      {{"speed", 5.0},
                       {"jumpSpeed", 6.0},
                       {"motor",
                        {{"acceleration", 18.0},
                         {"braking", 14.0},
                         {"airControl", 0.3},
                         {"inheritPlatformVelocity", true}}}}},
                     {"collider", {{"shape", "capsule"}, {"radius", 0.4}, {"halfHeight", 0.5}}},
                     {"gameplay",
                      {{"health", 100.0}, {"scoreValue", 50.0}, {"collectible", false}}},
                     {"playerSpawn", {{"slot", 0}, {"team", "alpha"}}},
                     {"replication",
                      {{"replicated", true},
                       {"ownerMode", "player"},
                       {"priority", 10.0},
                       {"properties",
                        Json::array({{{"key", "score"},
                                      {"valueType", "number"},
                                      {"audience", "all"}}})}}},
                     {"props", {{"team", "hero"}}},
                     {"assetIds", Json::array({"sfxAudio"})},
                     {"behaviors", Json::array({{{"id", "driver"}, {"scriptId", "driver3d"}}})}},
                    {{"id", "compoundCrate"},
                     {"name", "CompoundCrate"},
                     {"transform", {{"position", {-2.0, 1.5, 2.0}}}},
                     {"body",
                      {{"type", "dynamic"},
                       {"mass", 3.0},
                       {"materialId", "defaultMat"},
                       {"ccd", true}}},
                     {"collider",
                      {{"shape", "compound"},
                       {"shapes",
                        Json::array({{{"shape", "box"},
                                      {"position", {0.0, 0.0, 0.0}},
                                      {"rotation", {0.0, 0.0, 0.0, 1.0}},
                                      {"halfExtents", {0.5, 0.5, 0.5}}},
                                     {{"shape", "sphere"},
                                      {"position", {0.0, 0.6, 0.0}},
                                      {"rotation", {0.0, 0.0, 0.0, 1.0}},
                                      {"radius", 0.25}}})}}}},
                    {{"id", "meshRamp"},
                     {"name", "MeshRamp"},
                     {"transform", {{"position", {-4.0, 0.0, 0.0}}}},
                     {"body", {{"type", "static"}}},
                     {"collider",
                      {{"shape", "mesh"},
                       {"vertices",
                        Json::array({{0.0, 0.0, 0.0}, {2.0, 0.0, 0.0}, {0.0, 0.0, 2.0}})},
                       {"indices", Json::array({0, 1, 2})}}}},
                    {{"id", "modelActor"},
                     {"name", "ModelActor"},
                     {"transform", {{"position", {0.0, 0.0, -3.0}}}},
                     {"visual",
                      {{"kind", "model"},
                       {"assetId", "meshModel"},
                       {"castShadow", true},
                       {"receiveShadow", true}}},
                     {"animator3d",
                      {{"clips", {{"idle", "clip:0"}, {"run", "clip:1"}}},
                       {"initialClip", "idle"},
                       {"playbackRate", 1.0},
                       {"loop", true}}},
                     {"assetIds", Json::array({"meshModel"})}},
                    {{"id", "decalMark"},
                     {"name", "DecalMark"},
                     {"transform", {{"position", {0.0, 0.5, -3.0}}}},
                     {"decal3d",
                      {{"assetId", "decalTex"},
                       {"receiverId", "modelActor"},
                       {"size", {{"x", 1.0}, {"y", 1.0}, {"z", 0.5}}},
                       {"opacity", 0.9},
                       {"renderOrder", 1}}}},
                    {{"id", "mainCam"},
                     {"name", "MainCamera"},
                     {"transform", {{"position", {0.0, 2.0, 6.0}}}},
                     {"camera3d",
                      {{"projection",
                        {{"kind", "perspective"}, {"fov", 65.0}, {"near", 0.1}, {"far", 200.0}}},
                       {"behavior", {{"kind", "fixed"}}}}}},
                    {{"id", "sunLight"},
                     {"name", "SunLight"},
                     {"transform", {{"position", {0.0, 10.0, 0.0}}}},
                     {"light3d",
                      {{"kind", "directional"},
                       {"color", "#fff4e0"},
                       {"intensity", 1.5},
                       {"castShadow", true}}}},
                    {{"id", "lampLight"},
                     {"name", "LampLight"},
                     {"transform", {{"position", {3.0, 3.0, 0.0}}}},
                     {"light3d",
                      {{"kind", "point"},
                       {"color", "#80c0ff"},
                       {"intensity", 2.0},
                       {"range", 12.0},
                       {"decay", 2.0},
                       {"castShadow", false}}}},
                    {{"id", "particleHost"},
                     {"name", "ParticleHost"},
                     {"transform", {{"position", {0.0, 1.0, -1.0}}}},
                     {"particles",
                      {{"emitters", Json::array({{{"id", "spark"},
                                                  {"rate", 20.0},
                                                  {"maxParticles", 32},
                                                  {"speed", 1.0},
                                                  {"lifetime", 1.0}}})}}}},
                    {{"id", "prefabInst"},
                     {"name", "PrefabInstance"},
                     {"transform", {{"position", {4.0, 0.0, 2.0}}}},
                     {"prefabId", "propPrefab"},
                     {"prefabOverrides", Json::array({{{"entityId", "part"},
                                                       {"name", "OverriddenPart"},
                                                       {"props", {{"tag", "custom"}}}}})}},
                    {{"id", "visualAnchor"},
                     {"name", "VisualAnchor"},
                     {"transform", {{"position", {-2.0, 1.0, -2.0}}}},
                     {"visual", {{"kind", "primitive"}, {"shape", "capsule"}}}},
                    {{"id", "ephemeral3d"},
                     {"name", "Ephemeral3D"},
                     {"transform", {{"position", {6.0, 0.0, 0.0}}}}},
                })},
           },
           {
               {"id", "sceneB"},
               {"entities",
                Json::array({{{"id", "goal3d"}, {"transform", {{"position", {0.0, 0.0, 0.0}}}}}})},
           },
       })}};
}

Json make2dFeatureDocument(const std::string &driverSource) {
  const std::string digestD(64, 'd');
  const std::string digestE(64, 'e');
  const Json frame0 = {{"x", 0}, {"y", 0}, {"width", 8}, {"height", 8}};
  const Json frame1 = {{"x", 8}, {"y", 0}, {"width", 8}, {"height", 8}};

  return Json{
      {"engine", "native-cpp-1"},
      {"schemaVersion", 5},
      {"dimension", "2d"},
      {"id", "feature-coverage-2d"},
      {"title", "All-in-One 2D Feature Scene"},
      {"initialSceneId", "sceneA"},
      {"gravity", {{"x", 0.0}, {"y", 0.0}}},
      {"assets", Json::array({
                     {{"id", "atlas2d"},
                      {"kind", "image"},
                      {"path", "sprites/atlas.png"},
                      {"size", 16},
                      {"digest", digestD}},
                     {{"id", "sfxAudio2d"},
                      {"kind", "audio"},
                      {"path", "audio/sfx2d.wav"},
                      {"size", 16},
                      {"digest", digestE}},
                 })},
      {"prefabs",
       Json::array({{
           {"id", "propPrefab2d"},
           {"entities", Json::array({{
                            {"id", "part2d"},
                            {"name", "PrefabPart2D"},
                            {"transform", {{"x", 1.0}, {"y", 0.0}}},
                            {"sprite", {{"assetId", "atlas2d"}, {"width", 1.0}, {"height", 1.0}}},
                            {"props", {{"role", "prefab2d"}}},
                        }})},
       }})},
      {"scripts",
       Json::array({{{"id", "driver2d"}, {"language", "luau"}, {"source", driverSource}}})},
      {"scenes",
       Json::array({
           {
               {"id", "sceneA"},
               {"entities",
                Json::array({
                    {{"id", "floor2d"},
                     {"name", "Floor2D"},
                     {"transform", {{"x", 0.0}, {"y", -2.0}}},
                     {"body2d", {{"type", "static"}, {"velocity", {{"x", 0.0}, {"y", 0.0}}}}},
                     {"collider2d", {{"width", 20.0}, {"height", 1.0}}}},
                    {{"id", "actor2d"},
                     {"name", "Actor2D"},
                     {"transform", {{"x", 0.0}, {"y", 1.0}}},
                     {"body2d", {{"type", "kinematic"}, {"velocity", {{"x", 0.0}, {"y", 0.0}}}}},
                     {"collider2d", {{"width", 1.0}, {"height", 1.0}}},
                     {"sprite", {{"assetId", "atlas2d"}, {"width", 1.0}, {"height", 1.0}}},
                     {"animator",
                      {{"frames", Json::array({frame0})},
                       {"ticksPerFrame", 1},
                       {"clips",
                        {{"walk",
                          {{"frames", Json::array({frame0, frame1})},
                           {"ticksPerFrame", 1},
                           {"loop", true}}}}}}},
                     {"gameplay",
                      {{"health", 100.0}, {"scoreValue", 25.0}, {"collectible", false}}},
                     {"props", {{"role", "actor"}}},
                     {"assetIds", Json::array({"atlas2d", "sfxAudio2d"})},
                     {"behaviors", Json::array({{{"id", "driver"}, {"scriptId", "driver2d"}}})}},
                    {{"id", "tiles2d"},
                     {"name", "Tiles2D"},
                     {"transform", {{"x", 0.0}, {"y", -4.0}}},
                     {"tilemap",
                      {{"assetId", "atlas2d"},
                       {"tiles", Json::array({{{"x", 0.0},
                                               {"y", 0.0},
                                               {"width", 1.0},
                                               {"height", 1.0},
                                               {"solid", true}}})}}}},
                    {{"id", "cam2d"},
                     {"name", "Camera2D"},
                     {"transform", {{"x", 0.0}, {"y", 0.0}}},
                     {"camera2d", {{"zoom", 1.0}, {"width", 16.0}, {"height", 9.0}}}},
                    {{"id", "lamp2d"},
                     {"name", "Light2D"},
                     {"transform", {{"x", 2.0}, {"y", 2.0}}},
                     {"light2d",
                      {{"color", "#ffeeaa"},
                       {"intensity", 1.0},
                       {"radius", 6.0},
                       {"falloff", 1.0}}}},
                    {{"id", "prefabInst2d"},
                     {"name", "PrefabInstance2D"},
                     {"transform", {{"x", 5.0}, {"y", 0.0}}},
                     {"prefabId", "propPrefab2d"},
                     {"prefabOverrides", Json::array({{{"entityId", "part2d"},
                                                       {"name", "Overridden2D"},
                                                       {"props", {{"tag", "custom2d"}}}}})}},
                    {{"id", "ephemeral2d"},
                     {"name", "Ephemeral2D"},
                     {"transform", {{"x", 8.0}, {"y", 0.0}}}},
                })},
           },
           {
               {"id", "sceneB"},
               {"entities",
                Json::array({{{"id", "goal2d"}, {"transform", {{"x", 0.0}, {"y", 0.0}}}}})},
           },
       })}};
}

// ============================================================================
// 5. Document Round-Trip & Reverse Teardown Checks
// ============================================================================

void verify3dDocumentRoundTripAndTeardown(const NativeGameDocument &typed3d) {
  const Json serialized = toJson(typed3d);
  const NativeGameDocument roundTripped = fromJson_NativeGameDocument(serialized);
  require(roundTripped == typed3d, "3D feature document failed typed -> JSON -> typed round-trip");

  Document doc(typed3d);
  const auto addTx = fromJson_NativeGameTransaction(normalizeSchema(
      transactionSchema("3d"),
      Json{{"requestId", "fc-3d-add"},
           {"expectedRevision", 0},
           {"operations", Json::array({{{"kind", "addEntity"},
                                        {"sceneId", "sceneA"},
                                        {"entity",
                                         {{"id", "temp3d"},
                                          {"transform", {{"position", {9.0, 0.0, 0.0}}}}}}}})}}));
  const auto afterAdd = doc.transactTyped(addTx);
  require(afterAdd.revision == 1, "3D addEntity transaction revision mismatch");
  require(fromJson_NativeGameDocument(toJson(afterAdd.document)) == afterAdd.document,
          "3D post-transaction typed -> JSON -> typed round-trip failed");

  const auto removeTx = fromJson_NativeGameTransaction(normalizeSchema(
      transactionSchema("3d"), Json{{"requestId", "fc-3d-remove"},
                                    {"expectedRevision", 1},
                                    {"operations", Json::array({{{"kind", "removeEntity"},
                                                                 {"sceneId", "sceneA"},
                                                                 {"entityId", "temp3d"}}})}}));
  const auto afterRemove = doc.transactTyped(removeTx);
  require(afterRemove.revision == 2, "3D removeEntity reverse teardown revision mismatch");

  const auto afterUndo = doc.undoTyped(2);
  require(afterUndo.revision == 3, "3D undo revision mismatch");
  const auto afterRedo = doc.redoTyped(3);
  require(afterRedo.revision == 4, "3D redo revision mismatch");
}

void verify2dDocumentRoundTripAndTeardown(const NativeGameDocument &typed2d) {
  const Json serialized = toJson(typed2d);
  const NativeGameDocument roundTripped = fromJson_NativeGameDocument(serialized);
  require(roundTripped == typed2d, "2D feature document failed typed -> JSON -> typed round-trip");

  Document doc(typed2d);
  const auto addTx = fromJson_NativeGame2dTransaction(normalizeSchema(
      transactionSchema("2d"),
      Json{{"requestId", "fc-2d-add"},
           {"expectedRevision", 0},
           {"operations",
            Json::array(
                {{{"kind", "addEntity"},
                  {"sceneId", "sceneA"},
                  {"entity", {{"id", "temp2d"}, {"transform", {{"x", 9.0}, {"y", 0.0}}}}}}})}}));
  const auto afterAdd = doc.transactTyped(addTx);
  require(afterAdd.revision == 1, "2D addEntity transaction revision mismatch");
  require(fromJson_NativeGameDocument(toJson(afterAdd.document)) == afterAdd.document,
          "2D post-transaction typed -> JSON -> typed round-trip failed");

  const auto removeTx = fromJson_NativeGame2dTransaction(normalizeSchema(
      transactionSchema("2d"), Json{{"requestId", "fc-2d-remove"},
                                    {"expectedRevision", 1},
                                    {"operations", Json::array({{{"kind", "removeEntity"},
                                                                 {"sceneId", "sceneA"},
                                                                 {"entityId", "temp2d"}}})}}));
  const auto afterRemove = doc.transactTyped(removeTx);
  require(afterRemove.revision == 2, "2D removeEntity reverse teardown revision mismatch");

  const auto afterUndo = doc.undoTyped(2);
  require(afterUndo.revision == 3, "2D undo revision mismatch");
  const auto afterRedo = doc.redoTyped(3);
  require(afterRedo.revision == 4, "2D redo revision mismatch");
}

} // namespace

int main() {
  try {
    // 1. Runtime reflection verification of all authored components
    verifyAllComponentDescriptorsAtRuntime();

    // 2. Build & verify 100% of 3D and 2D script command kinds
    const auto cmds3dTick0 = make3dTick0Commands();
    const auto cmds3dTick1 = make3dTick1Commands();
    std::vector<Json> all3dCommands = cmds3dTick0;
    all3dCommands.insert(all3dCommands.end(), cmds3dTick1.begin(), cmds3dTick1.end());
    verifyScriptCommandCoverage("NativeGameScriptCommand", all3dCommands, false);

    const auto cmds2dTick0 = make2dTick0Commands();
    const auto cmds2dTick1 = make2dTick1Commands();
    std::vector<Json> all2dCommands = cmds2dTick0;
    all2dCommands.insert(all2dCommands.end(), cmds2dTick1.begin(), cmds2dTick1.end());
    verifyScriptCommandCoverage("NativeGame2dScriptCommand", all2dCommands, true);

    // 3. Validate 3D & 2D feature scenes through Document + check component coverage
    const Json raw3d = make3dFeatureDocument(buildDriverScriptSource(cmds3dTick0, cmds3dTick1));
    const NativeGameDocument typed3d = validateDocumentTyped(raw3d);
    require(std::holds_alternative<NativeGame3dDocument>(typed3d),
            "Expected NativeGame3dDocument from validateDocumentTyped");
    verify3dDocumentRoundTripAndTeardown(typed3d);

    const Json raw2d = make2dFeatureDocument(buildDriverScriptSource(cmds2dTick0, cmds2dTick1));
    const NativeGameDocument typed2d = validateDocumentTyped(raw2d);
    require(std::holds_alternative<NativeGame2dDocument>(typed2d),
            "Expected NativeGame2dDocument from validateDocumentTyped");
    verify2dDocumentRoundTripAndTeardown(typed2d);

    std::set<AuthoredComponentId> coveredIds;
    std::set<std::string> coveredVariants;
    collectCoveredComponents(toJson(typed3d).at("scenes")[0].at("entities"), false, coveredIds,
                             coveredVariants);
    collectCoveredComponents(toJson(typed2d).at("scenes")[0].at("entities"), true, coveredIds,
                             coveredVariants);
    verifyFullComponentAndVariantCoverage(coveredIds, coveredVariants);

    // 4. Open 3D feature scene in Session, step deterministically, verify commands
    {
      Session session3d(typed3d, 42);
      const auto checkpoint = session3d.snapshot();
      const auto frame1 = session3d.stepTyped(TickInput{});
      require(std::holds_alternative<NativeFrame3D>(frame1), "Expected NativeFrame3D on 3D step");
      const auto &f3d = std::get<NativeFrame3D>(frame1);
      require(f3d.tick == 1, "3D tick count mismatch");
      require(std::abs(f3d.score - 10.0) < 1e-9, "3D score command did not commit");
      require(f3d.hostRequests.size() == 2, "3D save+load hostRequests count mismatch");
      require(f3d.ui.has_value(), "3D UI frame missing");

      bool sawSpawned = false;
      bool sawEphemeral = false;
      bool sawHeroHealth = false;
      for (const auto &entity : f3d.entities) {
        if (entity.id == "spawned3d") {
          sawSpawned = true;
        }
        if (entity.id == "ephemeral3d") {
          sawEphemeral = true;
        }
        if (entity.id == "heroChar" && entity.gameplay.has_value() &&
            std::abs(entity.gameplay->health - 85.0) < 1e-9) {
          sawHeroHealth = true;
        }
      }
      require(sawSpawned, "3D spawn command did not create spawned3d");
      require(!sawEphemeral, "3D despawn command did not remove ephemeral3d");
      require(sawHeroHealth, "3D health command did not apply to heroChar");

      auto f1Json = toJson(frame1);
      require(!f1Json.at("events").empty(), "3D emit command produced no event");
      require(!f1Json.at("queryResults").empty(), "3D query command produced no result");
      require(f1Json.at("presentationEvents").size() >= 4,
              "3D audio/stopAudio/particles/emitParticles presentationEvents missing");
      require(!f1Json.at("particles").empty(), "3D emitParticles produced no particle samples");
      require(f1Json.at("ui").at("nodes")[0].at("text") == "tick1",
              "3D ui command did not update statusText");

      // Deterministic checkpoint replay
      session3d.restore(checkpoint);
      const auto replayed = session3d.stepTyped(TickInput{});
      auto repJson = toJson(replayed);
      require(repJson.at("generation").get<std::int64_t>() >
                  f1Json.at("generation").get<std::int64_t>(),
              "3D restore must advance generation");
      normalizeFrameGeneration(repJson, f1Json.at("generation").get<std::int64_t>());
      require(repJson == f1Json, "3D feature scene failed deterministic snapshot replay");

      // Tick 2 exercises transition command to sceneB
      const auto frame2 = session3d.stepTyped(TickInput{});
      const auto &f3d2 = std::get<NativeFrame3D>(frame2);
      require(f3d2.sceneId == "sceneB", "3D transition command did not switch to sceneB");
    }

    // 5. Open 2D feature scene in Session, step deterministically, verify commands
    {
      Session session2d(typed2d, 99);
      const auto checkpoint = session2d.snapshot();
      const auto frame1 = session2d.stepTyped(TickInput{});
      require(std::holds_alternative<NativeFrame2D>(frame1), "Expected NativeFrame2D on 2D step");
      const auto &f2d = std::get<NativeFrame2D>(frame1);
      require(f2d.tick == 1, "2D tick count mismatch");
      require(std::abs(f2d.score - 12.0) < 1e-9, "2D score command did not commit");
      require(f2d.hostRequests.size() == 2, "2D save+load hostRequests count mismatch");

      bool sawSpawned = false;
      bool sawEphemeral = false;
      bool sawActorHealth = false;
      for (const auto &entity : f2d.entities) {
        if (entity.id == "spawned2d") {
          sawSpawned = true;
        }
        if (entity.id == "ephemeral2d") {
          sawEphemeral = true;
        }
        if (entity.id == "actor2d" && entity.gameplay.has_value() &&
            std::abs(entity.gameplay->health - 80.0) < 1e-9) {
          sawActorHealth = true;
        }
      }
      require(sawSpawned, "2D spawn command did not create spawned2d");
      require(!sawEphemeral, "2D despawn command did not remove ephemeral2d");
      require(sawActorHealth, "2D health command did not apply to actor2d");

      auto f1Json = toJson(frame1);
      require(!f1Json.at("events").empty(), "2D emit command produced no event");
      require(!f1Json.at("queryResults").empty(), "2D query command produced no result");
      require(f1Json.at("presentationEvents").size() >= 3,
              "2D audio/stopAudio/particles presentationEvents missing");

      // Deterministic checkpoint replay
      session2d.restore(checkpoint);
      const auto replayed = session2d.stepTyped(TickInput{});
      auto repJson = toJson(replayed);
      require(repJson.at("generation").get<std::int64_t>() >
                  f1Json.at("generation").get<std::int64_t>(),
              "2D restore must advance generation");
      normalizeFrameGeneration(repJson, f1Json.at("generation").get<std::int64_t>());
      require(repJson == f1Json, "2D feature scene failed deterministic snapshot replay");

      // Tick 2 exercises transition command to sceneB
      const auto frame2 = session2d.stepTyped(TickInput{});
      const auto &f2d2 = std::get<NativeFrame2D>(frame2);
      require(f2d2.sceneId == "sceneB", "2D transition command did not switch to sceneB");
    }

    std::cout << "FeatureCoverageTest passed: " << coveredIds.size() << "/"
              << kAuthoredComponentCount << " authored components, " << coveredVariants.size()
              << " variant options, " << all3dCommands.size() << " 3D script commands, "
              << all2dCommands.size() << " 2D script commands verified.\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << "FeatureCoverageTest FAILED: " << error.what() << '\n';
    return 1;
  }
}
