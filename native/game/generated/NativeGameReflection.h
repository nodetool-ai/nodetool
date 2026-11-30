// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/src/native-game.ts
// Regenerate with: npx tsx packages/protocol/scripts/generate-native-game-cpp.ts

#pragma once

#include <array>
#include <cstdint>
#include <optional>
#include <span>
#include <string_view>

namespace nodetool::game::schema::reflect {

enum class FieldKind {
    String,
    Int,
    Double,
    Bool,
    Enum,
    Struct,
    Indirect,
    Variant,
    Array,
    Map,
    Tuple,
    JsonValue,
    Custom,
};

struct FieldMeta {
    std::string_view jsonKey;
    std::string_view cppName;
    FieldKind kind;
    std::string_view typeName;
    bool optional;
    bool nullable;
    bool hasDefault;
    std::string_view defaultJson;
    bool hasMin;
    double minValue;
    bool minExclusive;
    bool hasMax;
    double maxValue;
    bool maxExclusive;
    int64_t minLength;
    int64_t maxLength;
    int64_t tupleSize;
    std::string_view pattern;
    std::span<const std::string_view> enumValues;
};

struct EnumMeta {
    std::string_view name;
    std::span<const std::string_view> values;
};

struct StructMeta {
    std::string_view name;
    bool isStrict;
    std::span<const FieldMeta> fields;
};

namespace detail {
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameBodyType = {std::string_view("static"), std::string_view("dynamic"), std::string_view("kinematic")};
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameColliderOption0Shape = {std::string_view("box"), std::string_view("sphere"), std::string_view("capsule")};
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameVisualPrimitiveShape = {std::string_view("box"), std::string_view("sphere"), std::string_view("capsule")};
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameMaterial3DAlphaMode = {std::string_view("opaque"), std::string_view("mask"), std::string_view("blend")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeGameParticleEmitterSpace = {std::string_view("world"), std::string_view("local")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeGameParticleEmitterBlend = {std::string_view("normal"), std::string_view("additive")};
inline constexpr std::array<std::string_view, 6> kEnum_NativeGameAssetKind = {std::string_view("model"), std::string_view("image"), std::string_view("audio"), std::string_view("font"), std::string_view("collider"), std::string_view("buffer")};
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameUiTreeNodesItemTextAlign = {std::string_view("left"), std::string_view("center"), std::string_view("right")};
inline constexpr std::array<std::string_view, 4> kEnum_NativeGameUiTreeNodesItemBarDirection = {std::string_view("leftToRight"), std::string_view("rightToLeft"), std::string_view("bottomToTop"), std::string_view("topToBottom")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeGame2dEntityBody2dType = {std::string_view("static"), std::string_view("kinematic")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeGame2dEntitySpriteBlend = {std::string_view("normal"), std::string_view("additive")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeGame2dEntitySpriteFaceMotion = {std::string_view("left"), std::string_view("right")};
inline constexpr std::array<std::string_view, 4> kEnum_NativeGame2dSceneBackgroundsItemMode = {std::string_view("none"), std::string_view("repeat"), std::string_view("repeatX"), std::string_view("mirror")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeGame2dSceneBackgroundsItemSampling = {std::string_view("nearest"), std::string_view("linear")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeGame2dAssetSampling = {std::string_view("nearest"), std::string_view("linear")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeSaveScope = {std::string_view("progress"), std::string_view("settings")};
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameEventOption0Phase = {std::string_view("enter"), std::string_view("stay"), std::string_view("exit")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeGameParticleSampleBlend = {std::string_view("normal"), std::string_view("additive")};

inline constexpr std::array<FieldMeta, 2> kFields_NativeGameEnvironment3DAmbient = {{
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameEnvironment3DFog = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"density", "density", FieldKind::Double, "double", false, false, true, "0.02", true, 0.000001, false, true, 10.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"baseHeight", "baseHeight", FieldKind::Double, "double", false, false, true, "0", true, -10000.0, false, true, 10000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"heightFalloff", "heightFalloff", FieldKind::Double, "double", false, false, true, "0.2", true, 0.000001, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"maxOpacity", "maxOpacity", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameEnvironment3DShadowsCascades = {{
    {"count", "count", FieldKind::Int, "int64_t", false, false, true, "3", true, 2.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"split", "split", FieldKind::Double, "double", false, false, true, "0.5", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"maxDistance", "maxDistance", FieldKind::Double, "double", false, false, true, "200", true, 0.0, true, true, 5000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameEnvironment3DShadows = {{
    {"enabled", "enabled", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"mapSize", "mapSize", FieldKind::Variant, "NativeGameEnvironment3DShadowsMapSize", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"extent", "extent", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"cascades", "cascades", FieldKind::Struct, "NativeGameEnvironment3DShadowsCascades", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 1> kFields_NativeGameEnvironment3DSkyColor = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameEnvironment3DSkyProcedural = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sunEntityId", "sunEntityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}},
    {"turbidity", "turbidity", FieldKind::Double, "double", false, false, true, "10", true, 1.0, false, true, 20.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"rayleigh", "rayleigh", FieldKind::Double, "double", false, false, true, "2", true, 0.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"groundColor", "groundColor", FieldKind::String, "string", false, false, true, "\"#3d3a36\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 8.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameEnvironment3DPostProcessingBloom = {{
    {"threshold", "threshold", FieldKind::Double, "double", false, false, true, "0.85", true, 0.0, false, true, 8.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"softness", "softness", FieldKind::Double, "double", false, false, true, "0.1", true, 0.0, false, true, 0.5, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"radius", "radius", FieldKind::Double, "double", false, false, true, "0.4", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameEnvironment3DPostProcessingVignette = {{
    {"intensity", "intensity", FieldKind::Double, "double", false, false, true, "0.4", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"radius", "radius", FieldKind::Double, "double", false, false, true, "0.5", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"softness", "softness", FieldKind::Double, "double", false, false, true, "0.5", true, 0.01, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameEnvironment3DPostProcessing = {{
    {"enabled", "enabled", FieldKind::Bool, "bool", false, false, true, "true", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"exposure", "exposure", FieldKind::Double, "double", false, false, true, "1", true, 0.03125, false, true, 16.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"toneMapping", "toneMapping", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"bloom", "bloom", FieldKind::Struct, "NativeGameEnvironment3DPostProcessingBloom", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"vignette", "vignette", FieldKind::Struct, "NativeGameEnvironment3DPostProcessingVignette", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"antialias", "antialias", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameEnvironment3D = {{
    {"background", "background", FieldKind::String, "string", false, false, true, "\"#202838\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"ambient", "ambient", FieldKind::Struct, "NativeGameEnvironment3DAmbient", false, false, true, "{\"color\":\"#ffffff\",\"intensity\":0.5}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"fog", "fog", FieldKind::Struct, "NativeGameEnvironment3DFog", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"shadows", "shadows", FieldKind::Struct, "NativeGameEnvironment3DShadows", false, false, true, "{\"enabled\":true,\"mapSize\":1024,\"extent\":30}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sky", "sky", FieldKind::Variant, "NativeGameEnvironment3DSky", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"postProcessing", "postProcessing", FieldKind::Struct, "NativeGameEnvironment3DPostProcessing", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameTransform = {{
    {"position", "position", FieldKind::Tuple, "double", false, false, true, "[0,0,0]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"rotation", "rotation", FieldKind::Tuple, "double", false, false, true, "[0,0,0,1]", false, 0.0, false, false, 0.0, false, -1, -1, 4, "", std::span<const std::string_view>{}},
    {"scale", "scale", FieldKind::Tuple, "double", false, false, true, "[1,1,1]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGameBehavior = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"scriptId", "scriptId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"props", "props", FieldKind::Map, "json", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"maxCommands", "maxCommands", FieldKind::Int, "int64_t", false, false, true, "128", true, 1.0, false, true, 1024.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"maxTickMs", "maxTickMs", FieldKind::Double, "double", false, false, true, "20", true, 0.0, true, true, 20.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"maxStateBytes", "maxStateBytes", FieldKind::Int, "int64_t", false, false, true, "65536", true, 1.0, false, true, 1048576.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"maxTimers", "maxTimers", FieldKind::Int, "int64_t", false, false, true, "32", true, 0.0, false, true, 128.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGamePrefabOverride = {{
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"name", "name", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"transform", "transform", FieldKind::Struct, "NativeGameTransform", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"props", "props", FieldKind::Map, "json", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"behaviors", "behaviors", FieldKind::Array, "NativeGameBehavior", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
    {"assetIds", "assetIds", FieldKind::Array, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameBody = {{
    {"type", "type", FieldKind::Enum, "NativeGameBodyType", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameBodyType},
    {"mass", "mass", FieldKind::Double, "double", false, false, true, "1", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"velocity", "velocity", FieldKind::Tuple, "double", false, false, true, "[0,0,0]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGameColliderOption0 = {{
    {"shape", "shape", FieldKind::Enum, "NativeGameColliderOption0Shape", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameColliderOption0Shape},
    {"halfExtents", "halfExtents", FieldKind::Tuple, "double", false, false, true, "[0.5,0.5,0.5]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"radius", "radius", FieldKind::Double, "double", false, false, true, "0.5", true, 0.0, true, true, 10000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"halfHeight", "halfHeight", FieldKind::Double, "double", false, false, true, "0.5", true, 0.0, true, true, 10000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sensor", "sensor", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"layer", "layer", FieldKind::Int, "int64_t", false, false, true, "0", true, 0.0, false, true, 15.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"mask", "mask", FieldKind::Int, "int64_t", false, false, true, "65535", true, 0.0, false, true, 65535.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameColliderOption1 = {{
    {"shape", "shape", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"vertices", "vertices", FieldKind::Array, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, 3, 100000, -1, "", std::span<const std::string_view>{}},
    {"indices", "indices", FieldKind::Array, "int64_t", false, false, false, "", false, 0.0, false, false, 0.0, false, 3, 300000, -1, "", std::span<const std::string_view>{}},
    {"sensor", "sensor", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"layer", "layer", FieldKind::Int, "int64_t", false, false, true, "0", true, 0.0, false, true, 15.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"mask", "mask", FieldKind::Int, "int64_t", false, false, true, "65535", true, 0.0, false, true, 65535.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameCharacter = {{
    {"speed", "speed", FieldKind::Double, "double", false, false, true, "5", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"jumpSpeed", "jumpSpeed", FieldKind::Double, "double", false, false, true, "6", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"maxSlopeDegrees", "maxSlopeDegrees", FieldKind::Double, "double", false, false, true, "45", true, 0.0, false, true, 89.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"stepHeight", "stepHeight", FieldKind::Double, "double", false, false, true, "0.3", true, 0.0, false, true, 10.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameGameplay = {{
    {"health", "health", FieldKind::Double, "double", false, false, true, "100", true, 0.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"scoreValue", "scoreValue", FieldKind::Double, "double", false, false, true, "0", true, -1000000.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"collectible", "collectible", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"lifetimeTicks", "lifetimeTicks", FieldKind::Int, "int64_t", true, false, false, "", true, 1.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGameMaterial3D = {{
    {"color", "color", FieldKind::String, "string", false, false, true, "\"#ffffff\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"metalness", "metalness", FieldKind::Double, "double", false, false, true, "0", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"roughness", "roughness", FieldKind::Double, "double", false, false, true, "0.8", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"opacity", "opacity", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"emissive", "emissive", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"alphaMode", "alphaMode", FieldKind::Enum, "NativeGameMaterial3DAlphaMode", false, false, true, "\"opaque\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameMaterial3DAlphaMode},
    {"alphaCutoff", "alphaCutoff", FieldKind::Double, "double", false, false, true, "0.5", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGameVisualPrimitive = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"shape", "shape", FieldKind::Enum, "NativeGameVisualPrimitiveShape", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameVisualPrimitiveShape},
    {"color", "color", FieldKind::Tuple, "double", false, false, true, "[0.7,0.7,0.7,1]", false, 0.0, false, false, 0.0, false, -1, -1, 4, "", std::span<const std::string_view>{}},
    {"size", "size", FieldKind::Tuple, "double", false, false, true, "[1,1,1]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"material", "material", FieldKind::Struct, "NativeGameMaterial3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"castShadow", "castShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"receiveShadow", "receiveShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameVisualModel = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"cameraRelative", "cameraRelative", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"castShadow", "castShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"receiveShadow", "receiveShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameCamera3DProjection = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"fov", "fov", FieldKind::Double, "double", false, false, true, "60", true, 0.0, true, true, 179.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"near", "near", FieldKind::Double, "double", false, false, true, "0.1", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"far", "far", FieldKind::Double, "double", false, false, true, "1000", true, 0.0, true, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 1> kFields_NativeGameCamera3DBehavior = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameCamera3D = {{
    {"projection", "projection", FieldKind::Struct, "NativeGameCamera3DProjection", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"behavior", "behavior", FieldKind::Struct, "NativeGameCamera3DBehavior", false, false, true, "{\"kind\":\"fixed\"}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameAnimator3D = {{
    {"clips", "clips", FieldKind::Map, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"initialClip", "initialClip", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"playbackRate", "playbackRate", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 8.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, true, "true", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameLight3DDirectional = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"castShadow", "castShadow", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"shadowBias", "shadowBias", FieldKind::Double, "double", true, false, false, "", true, -0.01, false, true, 0.01, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"shadowNormalBias", "shadowNormalBias", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 8> kFields_NativeGameLight3DPoint = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"range", "range", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"decay", "decay", FieldKind::Double, "double", false, false, true, "2", true, 0.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"castShadow", "castShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"shadowBias", "shadowBias", FieldKind::Double, "double", true, false, false, "", true, -0.01, false, true, 0.01, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"shadowNormalBias", "shadowNormalBias", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameDecal3DSize = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, 0.001, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, 0.001, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"z", "z", FieldKind::Double, "double", false, false, false, "", true, 0.001, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameDecal3D = {{
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}},
    {"receiverId", "receiverId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}},
    {"size", "size", FieldKind::Struct, "NativeGameDecal3DSize", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"opacity", "opacity", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"renderOrder", "renderOrder", FieldKind::Int, "int64_t", false, false, true, "0", true, 0.0, false, true, 31.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameParticleEmitterBurstsItem = {{
    {"time", "time", FieldKind::Double, "double", false, false, true, "0", true, 0.0, false, true, 600.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"count", "count", FieldKind::Int, "int64_t", false, false, false, "", true, 1.0, false, true, 1024.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"cycles", "cycles", FieldKind::Int, "int64_t", false, false, true, "1", true, 1.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"interval", "interval", FieldKind::Double, "double", false, false, true, "0.1", true, 0.01, false, true, 60.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 1> kFields_NativeGameParticleEmitterShapePoint = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameParticleEmitterShapeSphere = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"radius", "radius", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"fromSurface", "fromSurface", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameParticleEmitterShapeCone = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"angle", "angle", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 90.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"radius", "radius", FieldKind::Double, "double", false, false, true, "0", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameParticleEmitterShapeBoxSize = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"z", "z", FieldKind::Double, "double", false, false, true, "0", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterShapeBox = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"size", "size", FieldKind::Struct, "NativeGameParticleEmitterShapeBoxSize", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterLifetimeOption1 = {{
    {"min", "min", FieldKind::Double, "double", false, false, false, "", true, 0.01, false, true, 60.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"max", "max", FieldKind::Double, "double", false, false, false, "", true, 0.01, false, true, 60.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterSpeedOption1 = {{
    {"min", "min", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"max", "max", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterSizeOption1 = {{
    {"min", "min", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"max", "max", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterRotationOption1 = {{
    {"min", "min", FieldKind::Double, "double", false, false, false, "", true, -1000000.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"max", "max", FieldKind::Double, "double", false, false, false, "", true, -1000000.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterSizeOverLifetimeItem = {{
    {"t", "t", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"value", "value", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterOpacityOverLifetimeItem = {{
    {"t", "t", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"value", "value", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterColorOverLifetimeItem = {{
    {"t", "t", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameParticleEmitterGravity = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, -1000.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, -1000.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"z", "z", FieldKind::Double, "double", false, false, true, "0", true, -1000.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 1> kFields_NativeGameParticleRenderBillboard = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameParticleRenderStretched = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"length", "length", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"speedScale", "speedScale", FieldKind::Double, "double", false, false, true, "0.1", true, 0.0, false, true, 10.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameParticleRenderMesh = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"shape", "shape", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"align", "align", FieldKind::String, "string", false, false, true, "\"world\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 25> kFields_NativeGameParticleEmitter = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"playOnStart", "playOnStart", FieldKind::Bool, "bool", false, false, true, "true", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"duration", "duration", FieldKind::Double, "double", false, false, true, "1", true, 0.01, false, true, 600.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, true, "true", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"rate", "rate", FieldKind::Double, "double", false, false, true, "10", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"bursts", "bursts", FieldKind::Array, "NativeGameParticleEmitterBurstsItem", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 8, -1, "", std::span<const std::string_view>{}},
    {"maxParticles", "maxParticles", FieldKind::Int, "int64_t", false, false, true, "256", true, 1.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"shape", "shape", FieldKind::Variant, "NativeGameParticleEmitterShape", false, false, true, "{\"kind\":\"point\"}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"space", "space", FieldKind::Enum, "NativeGameParticleEmitterSpace", false, false, true, "\"world\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameParticleEmitterSpace},
    {"lifetime", "lifetime", FieldKind::Variant, "NativeGameParticleEmitterLifetime", false, false, true, "1", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"speed", "speed", FieldKind::Variant, "NativeGameParticleEmitterSpeed", false, false, true, "1", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"size", "size", FieldKind::Variant, "NativeGameParticleEmitterSize", false, false, true, "0.1", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"rotation", "rotation", FieldKind::Variant, "NativeGameParticleEmitterRotation", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"angularVelocity", "angularVelocity", FieldKind::Variant, "NativeGameParticleEmitterRotation", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"color", "color", FieldKind::String, "string", false, false, true, "\"#ffffff\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"opacity", "opacity", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sizeOverLifetime", "sizeOverLifetime", FieldKind::Array, "NativeGameParticleEmitterSizeOverLifetimeItem", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 16, -1, "", std::span<const std::string_view>{}},
    {"opacityOverLifetime", "opacityOverLifetime", FieldKind::Array, "NativeGameParticleEmitterOpacityOverLifetimeItem", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 16, -1, "", std::span<const std::string_view>{}},
    {"colorOverLifetime", "colorOverLifetime", FieldKind::Array, "NativeGameParticleEmitterColorOverLifetimeItem", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 8, -1, "", std::span<const std::string_view>{}},
    {"gravity", "gravity", FieldKind::Struct, "NativeGameParticleEmitterGravity", false, false, true, "{\"x\":0,\"y\":0,\"z\":0}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"drag", "drag", FieldKind::Double, "double", false, false, true, "0", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"blend", "blend", FieldKind::Enum, "NativeGameParticleEmitterBlend", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameParticleEmitterBlend},
    {"unlit", "unlit", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"render", "render", FieldKind::Variant, "NativeGameParticleRender", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"softness", "softness", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 1> kFields_NativeGameParticles = {{
    {"emitters", "emitters", FieldKind::Array, "NativeGameParticleEmitter", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 8, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 19> kFields_NativeGameEntity = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Entity\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"parentId", "parentId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"prefabId", "prefabId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"prefabOverrides", "prefabOverrides", FieldKind::Array, "NativeGamePrefabOverride", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}},
    {"body", "body", FieldKind::Struct, "NativeGameBody", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"collider", "collider", FieldKind::Variant, "NativeGameCollider", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"character", "character", FieldKind::Struct, "NativeGameCharacter", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"gameplay", "gameplay", FieldKind::Struct, "NativeGameGameplay", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"visual", "visual", FieldKind::Variant, "NativeGameVisual", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"camera3d", "camera3d", FieldKind::Struct, "NativeGameCamera3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"animator3d", "animator3d", FieldKind::Struct, "NativeGameAnimator3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"light3d", "light3d", FieldKind::Variant, "NativeGameLight3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"decal3d", "decal3d", FieldKind::Struct, "NativeGameDecal3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"particles", "particles", FieldKind::Struct, "NativeGameParticles", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"transform", "transform", FieldKind::Struct, "NativeGameTransform", false, false, true, "{\"position\":[0,0,0],\"rotation\":[0,0,0,1],\"scale\":[1,1,1]}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"props", "props", FieldKind::Map, "json", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"assetIds", "assetIds", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
    {"behaviors", "behaviors", FieldKind::Array, "NativeGameBehavior", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameScene = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Scene\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"environment", "environment", FieldKind::Struct, "NativeGameEnvironment3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"activeCameraId", "activeCameraId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"entities", "entities", FieldKind::Array, "NativeGameEntity", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 100000, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGamePrefab = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Prefab\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"entities", "entities", FieldKind::Array, "NativeGameEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 10000, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameScript = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"source", "source", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 1048576, -1, "", std::span<const std::string_view>{}},
    {"stateVersion", "stateVersion", FieldKind::Int, "int64_t", false, false, true, "1", true, 1.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameAssetImportSettings = {{
    {"maxVertices", "maxVertices", FieldKind::Int, "int64_t", false, false, true, "100000", true, 1.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"maxIndices", "maxIndices", FieldKind::Int, "int64_t", false, false, true, "300000", true, 1.0, false, true, 3000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"maxNodes", "maxNodes", FieldKind::Int, "int64_t", false, false, true, "1000", true, 1.0, false, true, 10000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGameAsset = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"kind", "kind", FieldKind::Enum, "NativeGameAssetKind", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameAssetKind},
    {"digest", "digest", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-f0-9]{64}$", std::span<const std::string_view>{}},
    {"path", "path", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 4096, -1, "", std::span<const std::string_view>{}},
    {"size", "size", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 2147483647.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"dependencies", "dependencies", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 1024, -1, "", std::span<const std::string_view>{}},
    {"importSettings", "importSettings", FieldKind::Struct, "NativeGameAssetImportSettings", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameInputAction = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"bindings", "bindings", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 32, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameFixedCamera = {{
    {"position", "position", FieldKind::Tuple, "double", false, false, true, "[6,5,8]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"target", "target", FieldKind::Tuple, "double", false, false, true, "[0,0,0]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"fov", "fov", FieldKind::Double, "double", false, false, true, "60", true, 1.0, false, true, 179.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"up", "up", FieldKind::Tuple, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"near", "near", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"far", "far", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 11> kFields_NativeGameFirstPersonCamera = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"targetId", "targetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"offset", "offset", FieldKind::Tuple, "double", false, false, true, "[0,0.65,0]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"yaw", "yaw", FieldKind::Double, "double", false, false, true, "0", true, -1000000.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"pitch", "pitch", FieldKind::Double, "double", false, false, true, "0", true, -1.55, false, true, 1.55, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sensitivity", "sensitivity", FieldKind::Double, "double", false, false, true, "0.002", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"minPitch", "minPitch", FieldKind::Double, "double", false, false, true, "-1.3", true, -1.55, false, true, 1.55, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"maxPitch", "maxPitch", FieldKind::Double, "double", false, false, true, "1.3", true, -1.55, false, true, 1.55, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"fov", "fov", FieldKind::Double, "double", false, false, true, "78", true, 1.0, false, true, 179.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"near", "near", FieldKind::Double, "double", false, false, true, "0.03", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"far", "far", FieldKind::Double, "double", false, false, true, "160", true, 0.0, true, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGamePresentation = {{
    {"aspectRatio", "aspectRatio", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"hudWidth", "hudWidth", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"hudHeight", "hudHeight", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameUiTreeNodesItemPanelAnchor = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameUiTreeNodesItemPanelOffset = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, -4096.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, -4096.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 12> kFields_NativeGameUiTreeNodesItemPanel = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"parent", "parent", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"anchor", "anchor", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelAnchor", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"pivot", "pivot", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelAnchor", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"offset", "offset", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelOffset", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"width", "width", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"height", "height", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"visible", "visible", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"opacity", "opacity", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"color", "color", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"cornerRadius", "cornerRadius", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 256.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 15> kFields_NativeGameUiTreeNodesItemText = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"parent", "parent", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"anchor", "anchor", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelAnchor", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"pivot", "pivot", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelAnchor", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"offset", "offset", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelOffset", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"width", "width", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"height", "height", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"visible", "visible", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"opacity", "opacity", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"size", "size", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 256.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"color", "color", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"fontId", "fontId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"text", "text", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"align", "align", FieldKind::Enum, "NativeGameUiTreeNodesItemTextAlign", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameUiTreeNodesItemTextAlign},
}};
inline constexpr std::array<FieldMeta, 15> kFields_NativeGameUiTreeNodesItemBar = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"parent", "parent", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"anchor", "anchor", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelAnchor", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"pivot", "pivot", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelAnchor", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"offset", "offset", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelOffset", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"width", "width", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"height", "height", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"visible", "visible", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"opacity", "opacity", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"value", "value", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"max", "max", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"color", "color", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"background", "background", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"direction", "direction", FieldKind::Enum, "NativeGameUiTreeNodesItemBarDirection", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameUiTreeNodesItemBarDirection},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameUiTree = {{
    {"safeArea", "safeArea", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"nodes", "nodes", FieldKind::Array, "NativeGameUiTreeNodesItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameHudWidgetText = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"bounds", "bounds", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 4, "", std::span<const std::string_view>{}},
    {"text", "text", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 4096, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameHudWidgetButton = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"bounds", "bounds", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 4, "", std::span<const std::string_view>{}},
    {"text", "text", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"action", "action", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 16> kFields_NativeGame3dDocument = {{
    {"schemaVersion", "schemaVersion", FieldKind::Int, "int64_t", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"engine", "engine", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"dimension", "dimension", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"title", "title", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 256, -1, "", std::span<const std::string_view>{}},
    {"revision", "revision", FieldKind::Int, "int64_t", false, false, true, "0", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"initialSceneId", "initialSceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"scenes", "scenes", FieldKind::Array, "NativeGameScene", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 1024, -1, "", std::span<const std::string_view>{}},
    {"prefabs", "prefabs", FieldKind::Array, "NativeGamePrefab", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}},
    {"scripts", "scripts", FieldKind::Array, "NativeGameScript", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}},
    {"assets", "assets", FieldKind::Array, "NativeGameAsset", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 100000, -1, "", std::span<const std::string_view>{}},
    {"inputActions", "inputActions", FieldKind::Array, "NativeGameInputAction", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"camera", "camera", FieldKind::Variant, "NativeGameCamera", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"presentation", "presentation", FieldKind::Struct, "NativeGamePresentation", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"ui", "ui", FieldKind::Struct, "NativeGameUiTree", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"hud", "hud", FieldKind::Array, "NativeGameHudWidget", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGame2dTransform = {{
    {"x", "x", FieldKind::Double, "double", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Double, "double", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"rotation", "rotation", FieldKind::Double, "double", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"scaleX", "scaleX", FieldKind::Double, "double", false, false, true, "1", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"scaleY", "scaleY", FieldKind::Double, "double", false, false, true, "1", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGame2dPrefabOverride = {{
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"name", "name", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"transform", "transform", FieldKind::Struct, "NativeGame2dTransform", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"props", "props", FieldKind::Map, "json", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"behaviors", "behaviors", FieldKind::Array, "NativeGameBehavior", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
    {"assetIds", "assetIds", FieldKind::Array, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dEntityBody2dVelocity = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dEntityBody2d = {{
    {"type", "type", FieldKind::Enum, "NativeGame2dEntityBody2dType", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGame2dEntityBody2dType},
    {"velocity", "velocity", FieldKind::Struct, "NativeGame2dEntityBody2dVelocity", false, false, true, "{\"x\":0,\"y\":0}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"gravityScale", "gravityScale", FieldKind::Double, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGame2dEntityCollider2d = {{
    {"width", "width", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"height", "height", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sensor", "sensor", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"category", "category", FieldKind::Int, "int64_t", false, false, true, "1", true, 0.0, false, true, 4294967295.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"mask", "mask", FieldKind::Int, "int64_t", false, false, true, "4294967295", true, 0.0, false, true, 4294967295.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"oneWay", "oneWay", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGame2dEntitySpriteFrame = {{
    {"x", "x", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"width", "width", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"height", "height", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 11> kFields_NativeGame2dEntitySprite = {{
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}},
    {"width", "width", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"height", "height", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"layer", "layer", FieldKind::Int, "int64_t", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"frame", "frame", FieldKind::Struct, "NativeGame2dEntitySpriteFrame", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"tint", "tint", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"opacity", "opacity", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"blend", "blend", FieldKind::Enum, "NativeGame2dEntitySpriteBlend", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGame2dEntitySpriteBlend},
    {"unlit", "unlit", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"flipX", "flipX", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"faceMotion", "faceMotion", FieldKind::Enum, "NativeGame2dEntitySpriteFaceMotion", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGame2dEntitySpriteFaceMotion},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dEntityAnimatorClipsValue = {{
    {"frames", "frames", FieldKind::Array, "NativeGame2dEntitySpriteFrame", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}},
    {"ticksPerFrame", "ticksPerFrame", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, true, "true", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGame2dEntityAnimator = {{
    {"frames", "frames", FieldKind::Array, "NativeGame2dEntitySpriteFrame", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}},
    {"ticksPerFrame", "ticksPerFrame", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, true, "true", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"clips", "clips", FieldKind::Map, "NativeGame2dEntityAnimatorClipsValue", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGame2dEntityTilemapTilesItem = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"width", "width", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"height", "height", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"frame", "frame", FieldKind::Struct, "NativeGame2dEntitySpriteFrame", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"solid", "solid", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"oneWay", "oneWay", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGame2dEntityTilemap = {{
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}},
    {"tiles", "tiles", FieldKind::Array, "NativeGame2dEntityTilemapTilesItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"layer", "layer", FieldKind::Int, "int64_t", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"solid", "solid", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"category", "category", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 4294967295.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"mask", "mask", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 4294967295.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dEntityCamera2d = {{
    {"zoom", "zoom", FieldKind::Double, "double", false, false, true, "1", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"width", "width", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"height", "height", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGame2dEntityLight2d = {{
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"radius", "radius", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"falloff", "falloff", FieldKind::Double, "double", false, false, true, "1", true, 0.5, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"offset", "offset", FieldKind::Struct, "NativeGame2dEntityBody2dVelocity", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 17> kFields_NativeGame2dEntity = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Entity\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"parentId", "parentId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"prefabId", "prefabId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"prefabOverrides", "prefabOverrides", FieldKind::Array, "NativeGame2dPrefabOverride", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}},
    {"transform", "transform", FieldKind::Struct, "NativeGame2dTransform", false, false, true, "{\"x\":0,\"y\":0,\"rotation\":0,\"scaleX\":1,\"scaleY\":1}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"body2d", "body2d", FieldKind::Struct, "NativeGame2dEntityBody2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"collider2d", "collider2d", FieldKind::Struct, "NativeGame2dEntityCollider2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sprite", "sprite", FieldKind::Struct, "NativeGame2dEntitySprite", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"animator", "animator", FieldKind::Struct, "NativeGame2dEntityAnimator", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"tilemap", "tilemap", FieldKind::Struct, "NativeGame2dEntityTilemap", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"camera2d", "camera2d", FieldKind::Struct, "NativeGame2dEntityCamera2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"light2d", "light2d", FieldKind::Struct, "NativeGame2dEntityLight2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"gameplay", "gameplay", FieldKind::Struct, "NativeGameGameplay", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"props", "props", FieldKind::Map, "json", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"assetIds", "assetIds", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
    {"behaviors", "behaviors", FieldKind::Array, "NativeGameBehavior", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dVector = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dSceneLightingAmbient = {{
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGame2dSceneLightingPointsItem = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"radius", "radius", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"falloff", "falloff", FieldKind::Double, "double", false, false, false, "", true, 0.5, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dSceneLighting = {{
    {"required", "required", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"ambient", "ambient", FieldKind::Struct, "NativeGame2dSceneLightingAmbient", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"points", "points", FieldKind::Array, "NativeGame2dSceneLightingPointsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 32, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dSceneBackgroundsItemParallax = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 11> kFields_NativeGame2dSceneBackgroundsItem = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}},
    {"width", "width", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"height", "height", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"layer", "layer", FieldKind::Int, "int64_t", false, false, true, "-100", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"origin", "origin", FieldKind::Struct, "NativeGame2dEntityBody2dVelocity", false, false, true, "{\"x\":0,\"y\":0}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"parallax", "parallax", FieldKind::Struct, "NativeGame2dSceneBackgroundsItemParallax", false, false, true, "{\"x\":1,\"y\":1}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"scrollRate", "scrollRate", FieldKind::Struct, "NativeGame2dEntityBody2dVelocity", false, false, true, "{\"x\":0,\"y\":0}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"mode", "mode", FieldKind::Enum, "NativeGame2dSceneBackgroundsItemMode", false, false, true, "\"repeat\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGame2dSceneBackgroundsItemMode},
    {"frame", "frame", FieldKind::Struct, "NativeGame2dEntitySpriteFrame", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sampling", "sampling", FieldKind::Enum, "NativeGame2dSceneBackgroundsItemSampling", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGame2dSceneBackgroundsItemSampling},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGame2dScene = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Scene\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"entities", "entities", FieldKind::Array, "NativeGame2dEntity", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 20000, -1, "", std::span<const std::string_view>{}},
    {"gravity", "gravity", FieldKind::Struct, "NativeGame2dVector", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"lighting", "lighting", FieldKind::Struct, "NativeGame2dSceneLighting", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"backgrounds", "backgrounds", FieldKind::Array, "NativeGame2dSceneBackgroundsItem", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dPrefab = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Prefab\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"entities", "entities", FieldKind::Array, "NativeGame2dEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 10000, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dAssetPivot = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGame2dAssetTrim = {{
    {"sourceWidth", "sourceWidth", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sourceHeight", "sourceHeight", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"x", "x", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 10> kFields_NativeGame2dAsset = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"kind", "kind", FieldKind::Enum, "NativeGameAssetKind", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameAssetKind},
    {"digest", "digest", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-f0-9]{64}$", std::span<const std::string_view>{}},
    {"path", "path", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 4096, -1, "", std::span<const std::string_view>{}},
    {"size", "size", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 2147483647.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"dependencies", "dependencies", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 1024, -1, "", std::span<const std::string_view>{}},
    {"importSettings", "importSettings", FieldKind::Struct, "NativeGameAssetImportSettings", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sampling", "sampling", FieldKind::Enum, "NativeGame2dAssetSampling", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGame2dAssetSampling},
    {"pivot", "pivot", FieldKind::Struct, "NativeGame2dAssetPivot", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"trim", "trim", FieldKind::Struct, "NativeGame2dAssetTrim", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 18> kFields_NativeGame2dDocument = {{
    {"schemaVersion", "schemaVersion", FieldKind::Int, "int64_t", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"engine", "engine", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"dimension", "dimension", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"title", "title", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 256, -1, "", std::span<const std::string_view>{}},
    {"revision", "revision", FieldKind::Int, "int64_t", false, false, true, "0", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"initialSceneId", "initialSceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"scenes", "scenes", FieldKind::Array, "NativeGame2dScene", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 1024, -1, "", std::span<const std::string_view>{}},
    {"prefabs", "prefabs", FieldKind::Array, "NativeGame2dPrefab", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}},
    {"scripts", "scripts", FieldKind::Array, "NativeGameScript", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}},
    {"assets", "assets", FieldKind::Array, "NativeGame2dAsset", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 100000, -1, "", std::span<const std::string_view>{}},
    {"inputActions", "inputActions", FieldKind::Array, "NativeGameInputAction", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"hud", "hud", FieldKind::Array, "NativeGameHudWidget", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"gravity", "gravity", FieldKind::Struct, "NativeGame2dVector", false, false, true, "{\"x\":0,\"y\":-9.81}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"healthEntityId", "healthEntityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"camera2d", "camera2d", FieldKind::Struct, "NativeGame2dEntityCamera2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"lighting", "lighting", FieldKind::Struct, "NativeGame2dSceneLighting", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"backgrounds", "backgrounds", FieldKind::Array, "NativeGame2dSceneBackgroundsItem", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameScriptCommandSpawn = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entity", "entity", FieldKind::Struct, "NativeGameEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameScriptCommandDespawn = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameScriptCommandSetPosition = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"position", "position", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameScriptCommandSetVelocity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"velocity", "velocity", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameScriptCommandApplyImpulse = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"impulse", "impulse", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameScriptCommandMove = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"direction", "direction", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"jump", "jump", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameScriptCommandEmit = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"name", "name", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"data", "data", FieldKind::JsonValue, "json", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameScriptCommandQuery = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"queryId", "queryId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"origin", "origin", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"direction", "direction", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"maxDistance", "maxDistance", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameScriptCommandScore = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"amount", "amount", FieldKind::Double, "double", false, false, false, "", true, -1000000.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameScriptCommandHealth = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"amount", "amount", FieldKind::Double, "double", false, false, false, "", true, -1000000.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameScriptCommandTransition = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 9> kFields_NativeGameScriptCommandAudio = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"volume", "volume", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"bus", "bus", FieldKind::String, "string", false, false, true, "\"sfx\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"music", "music", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"position", "position", FieldKind::Tuple, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameScriptCommandStopAudio = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"voiceId", "voiceId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameScriptCommandParticles = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"count", "count", FieldKind::Int, "int64_t", false, false, false, "", true, 1.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"position", "position", FieldKind::Tuple, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeSaveCommand = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"scope", "scope", FieldKind::Enum, "NativeSaveScope", false, false, true, "\"progress\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeSaveScope},
    {"slot", "slot", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[A-Za-z0-9_-]{1,32}$", std::span<const std::string_view>{}},
    {"data", "data", FieldKind::Map, "json", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeLoadCommand = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"scope", "scope", FieldKind::Enum, "NativeSaveScope", false, false, true, "\"progress\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeSaveScope},
    {"slot", "slot", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[A-Za-z0-9_-]{1,32}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameScriptCommandUi = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"text", "text", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"value", "value", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"max", "max", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"visible", "visible", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameScriptCommandEmitParticles = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"emitter", "emitter", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"count", "count", FieldKind::Int, "int64_t", true, false, false, "", true, 1.0, false, true, 1024.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameScriptCommandSetVisual = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"rotation", "rotation", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 4, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dScriptCommandSpawn = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entity", "entity", FieldKind::Struct, "NativeGame2dEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dScriptCommandPlayAnimation = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"clip", "clip", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGame2dVisualOverride = {{
    {"frame", "frame", FieldKind::Struct, "NativeGame2dEntitySpriteFrame", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"tint", "tint", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"opacity", "opacity", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"flipX", "flipX", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"rotation", "rotation", FieldKind::Double, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"scaleX", "scaleX", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"scaleY", "scaleY", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dScriptCommandSetVisual = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"visual", "visual", FieldKind::Struct, "NativeGame2dVisualOverride", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dScriptCommandSetPosition = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"position", "position", FieldKind::Struct, "NativeGame2dVector", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dScriptCommandSetVelocity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"velocity", "velocity", FieldKind::Struct, "NativeGame2dVector", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dScriptCommandMove = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"direction", "direction", FieldKind::Struct, "NativeGame2dVector", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGame2dScriptCommandQuery = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"queryId", "queryId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"origin", "origin", FieldKind::Struct, "NativeGame2dVector", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"direction", "direction", FieldKind::Struct, "NativeGame2dVector", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"maxDistance", "maxDistance", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 9> kFields_NativeGame2dScriptCommandAudio = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"volume", "volume", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"bus", "bus", FieldKind::String, "string", false, false, true, "\"sfx\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"music", "music", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"position", "position", FieldKind::Struct, "NativeGame2dVector", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGame2dScriptCommandParticles = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"count", "count", FieldKind::Int, "int64_t", false, false, false, "", true, 1.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"position", "position", FieldKind::Struct, "NativeGame2dVector", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationAddScene = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"scene", "scene", FieldKind::Struct, "NativeGameScene", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationRemoveScene = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameOperationAddEntity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"entity", "entity", FieldKind::Struct, "NativeGameEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameOperationUpdateEntity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"entity", "entity", FieldKind::Struct, "NativeGameEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameOperationRemoveEntity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameOperationCloneEntity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"newId", "newId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationAddPrefab = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"prefab", "prefab", FieldKind::Struct, "NativeGamePrefab", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationRemovePrefab = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"prefabId", "prefabId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationSetScript = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"script", "script", FieldKind::Struct, "NativeGameScript", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationRemoveScript = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"scriptId", "scriptId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationSetAsset = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"asset", "asset", FieldKind::Struct, "NativeGameAsset", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationRemoveAsset = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationSetInputActions = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"inputActions", "inputActions", FieldKind::Array, "NativeGameInputAction", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationSetTitle = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"title", "title", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 256, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationReplaceDocument = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"document", "document", FieldKind::Struct, "NativeGame3dDocument", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameTransaction = {{
    {"requestId", "requestId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"expectedRevision", "expectedRevision", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"operations", "operations", FieldKind::Array, "NativeGameOperation", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 1024, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dOperationSetAsset = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"asset", "asset", FieldKind::Struct, "NativeGame2dAsset", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dOperationAddScene = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"scene", "scene", FieldKind::Struct, "NativeGame2dScene", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dOperationAddEntity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"entity", "entity", FieldKind::Struct, "NativeGame2dEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dOperationUpdateEntity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"entity", "entity", FieldKind::Struct, "NativeGame2dEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dOperationAddPrefab = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"prefab", "prefab", FieldKind::Struct, "NativeGame2dPrefab", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dOperationReplaceDocument = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"document", "document", FieldKind::Struct, "NativeGame2dDocument", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dTransaction = {{
    {"requestId", "requestId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"expectedRevision", "expectedRevision", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"operations", "operations", FieldKind::Array, "NativeGame2dOperation", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 1024, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameEventOption0 = {{
    {"a", "a", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"b", "b", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"sensor", "sensor", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"phase", "phase", FieldKind::Enum, "NativeGameEventOption0Phase", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameEventOption0Phase},
    {"normalX", "normalX", FieldKind::Double, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"normalY", "normalY", FieldKind::Double, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameEventOption1 = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"name", "name", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"data", "data", FieldKind::JsonValue, "json", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameEventOption2 = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameEventOption3 = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 8> kFields_NativePresentationEventOption0 = {{
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"presentationType", "presentationType", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"emitter", "emitter", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"count", "count", FieldKind::Int, "int64_t", true, false, false, "", true, 1.0, false, true, 1024.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 13> kFields_NativePresentationEventOption1 = {{
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"presentationType", "presentationType", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"volume", "volume", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"bus", "bus", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"music", "music", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"position", "position", FieldKind::Variant, "NativePresentationEventOption1Position", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"startTick", "startTick", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativePresentationEventOption2 = {{
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"presentationType", "presentationType", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"voiceId", "voiceId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 8> kFields_NativePresentationEventOption3 = {{
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"presentationType", "presentationType", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"count", "count", FieldKind::Int, "int64_t", false, false, false, "", true, 1.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"position", "position", FieldKind::Variant, "NativePresentationEventOption1Position", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeSaveRequestSave = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"scope", "scope", FieldKind::Enum, "NativeSaveScope", false, false, true, "\"progress\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeSaveScope},
    {"slot", "slot", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[A-Za-z0-9_-]{1,32}$", std::span<const std::string_view>{}},
    {"data", "data", FieldKind::Map, "json", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sequence", "sequence", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 3.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeSaveRequestLoad = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"scope", "scope", FieldKind::Enum, "NativeSaveScope", false, false, true, "\"progress\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeSaveScope},
    {"slot", "slot", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[A-Za-z0-9_-]{1,32}$", std::span<const std::string_view>{}},
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sequence", "sequence", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 3.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeFrame2DQueryResultsItem = {{
    {"queryId", "queryId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"ownerId", "ownerId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"hit", "hit", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"fraction", "fraction", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"position", "position", FieldKind::Variant, "NativePresentationEventOption1Position", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"normal", "normal", FieldKind::Tuple, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeFrame2DLogsItem = {{
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"behaviorId", "behaviorId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"message", "message", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 65536, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeFrameEntity2DTouching = {{
    {"up", "up", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"down", "down", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"left", "left", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"right", "right", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 25> kFields_NativeFrameEntity2D = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Entity\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"parentId", "parentId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"prefabId", "prefabId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"prefabOverrides", "prefabOverrides", FieldKind::Array, "NativeGame2dPrefabOverride", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}},
    {"transform", "transform", FieldKind::Struct, "NativeGame2dTransform", false, false, true, "{\"x\":0,\"y\":0,\"rotation\":0,\"scaleX\":1,\"scaleY\":1}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"body2d", "body2d", FieldKind::Struct, "NativeGame2dEntityBody2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"collider2d", "collider2d", FieldKind::Struct, "NativeGame2dEntityCollider2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sprite", "sprite", FieldKind::Struct, "NativeGame2dEntitySprite", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"animator", "animator", FieldKind::Struct, "NativeGame2dEntityAnimator", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"tilemap", "tilemap", FieldKind::Struct, "NativeGame2dEntityTilemap", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"camera2d", "camera2d", FieldKind::Struct, "NativeGame2dEntityCamera2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"light2d", "light2d", FieldKind::Struct, "NativeGame2dEntityLight2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"gameplay", "gameplay", FieldKind::Struct, "NativeGameGameplay", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"props", "props", FieldKind::Map, "json", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"assetIds", "assetIds", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
    {"behaviors", "behaviors", FieldKind::Array, "NativeGameBehavior", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
    {"grounded", "grounded", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"runtimeAge", "runtimeAge", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"spawnTick", "spawnTick", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"velocity", "velocity", FieldKind::Struct, "NativeGame2dVector", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"touching", "touching", FieldKind::Struct, "NativeFrameEntity2DTouching", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"animation", "animation", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"animationTick", "animationTick", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"visualOverride", "visualOverride", FieldKind::Struct, "NativeGame2dVisualOverride", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeFrame2DCamera = {{
    {"zoom", "zoom", FieldKind::Double, "double", false, false, true, "1", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"width", "width", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"height", "height", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"x", "x", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::span<const FieldMeta> kFields_NativeFrame2DLightingOption1{};
inline constexpr std::array<FieldMeta, 19> kFields_NativeFrame2D = {{
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"events", "events", FieldKind::Array, "NativeGameEvent", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 4096, -1, "", std::span<const std::string_view>{}},
    {"presentationEvents", "presentationEvents", FieldKind::Array, "NativePresentationEvent", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 8192, -1, "", std::span<const std::string_view>{}},
    {"hostRequests", "hostRequests", FieldKind::Array, "NativeSaveRequest", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 4, -1, "", std::span<const std::string_view>{}},
    {"queryResults", "queryResults", FieldKind::Array, "NativeFrame2DQueryResultsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 8192, -1, "", std::span<const std::string_view>{}},
    {"music", "music", FieldKind::Array, "NativePresentationEvent", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
    {"score", "score", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"health", "health", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"logs", "logs", FieldKind::Array, "NativeFrame2DLogsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"hud", "hud", FieldKind::Array, "NativeGameHudWidget", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"dimension", "dimension", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"authoredOrder", "authoredOrder", FieldKind::Map, "int64_t", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"worldTransforms", "worldTransforms", FieldKind::Map, "NativeGame2dTransform", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entities", "entities", FieldKind::Array, "NativeFrameEntity2D", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 20000, -1, "", std::span<const std::string_view>{}},
    {"camera", "camera", FieldKind::Struct, "NativeFrame2DCamera", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"lighting", "lighting", FieldKind::Variant, "NativeFrame2DLighting", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"backgrounds", "backgrounds", FieldKind::Array, "NativeGame2dSceneBackgroundsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameUiFrameInsets = {{
    {"top", "top", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"right", "right", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"bottom", "bottom", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"left", "left", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameUiFrame = {{
    {"safeArea", "safeArea", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"focusNavigation", "focusNavigation", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"nodes", "nodes", FieldKind::Array, "NativeGameUiTreeNodesItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"focusId", "focusId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"insets", "insets", FieldKind::Struct, "NativeGameUiFrameInsets", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 15> kFields_NativeGameParticleSample = {{
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 128, -1, "", std::span<const std::string_view>{}},
    {"emitterId", "emitterId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}},
    {"position", "position", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"velocity", "velocity", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"color", "color", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"opacity", "opacity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"life", "life", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"size", "size", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 100000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"rotation", "rotation", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"age", "age", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 60.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"lifetime", "lifetime", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 60.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"render", "render", FieldKind::Variant, "NativeGameParticleRender", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"blend", "blend", FieldKind::Enum, "NativeGameParticleSampleBlend", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameParticleSampleBlend},
    {"unlit", "unlit", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"softness", "softness", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 8> kFields_NativeFrameEntity3DVisualModel = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"cameraRelative", "cameraRelative", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"castShadow", "castShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"receiveShadow", "receiveShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"animation", "animation", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9999.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"animationTime", "animationTime", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"animationLoop", "animationLoop", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 1> kFields_NativeGame3dVisualOverride = {{
    {"rotation", "rotation", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 4, "", std::span<const std::string_view>{}},
}};
inline constexpr std::array<FieldMeta, 24> kFields_NativeFrameEntity3D = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Entity\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"parentId", "parentId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"prefabId", "prefabId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"prefabOverrides", "prefabOverrides", FieldKind::Array, "NativeGamePrefabOverride", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}},
    {"body", "body", FieldKind::Struct, "NativeGameBody", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"collider", "collider", FieldKind::Variant, "NativeGameCollider", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"character", "character", FieldKind::Struct, "NativeGameCharacter", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"gameplay", "gameplay", FieldKind::Struct, "NativeGameGameplay", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"visual", "visual", FieldKind::Variant, "NativeFrameEntity3DVisual", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"camera3d", "camera3d", FieldKind::Struct, "NativeGameCamera3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"animator3d", "animator3d", FieldKind::Struct, "NativeGameAnimator3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"light3d", "light3d", FieldKind::Variant, "NativeGameLight3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"decal3d", "decal3d", FieldKind::Struct, "NativeGameDecal3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"particles", "particles", FieldKind::Struct, "NativeGameParticles", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"transform", "transform", FieldKind::Struct, "NativeGameTransform", false, false, true, "{\"position\":[0,0,0],\"rotation\":[0,0,0,1],\"scale\":[1,1,1]}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"props", "props", FieldKind::Map, "json", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"assetIds", "assetIds", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
    {"behaviors", "behaviors", FieldKind::Array, "NativeGameBehavior", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
    {"grounded", "grounded", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"runtimeAge", "runtimeAge", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"spawnTick", "spawnTick", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"velocity", "velocity", FieldKind::Tuple, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}},
    {"visualOverride", "visualOverride", FieldKind::Struct, "NativeGame3dVisualOverride", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
}};
inline constexpr std::span<const FieldMeta> kFields_NativeFrame3DCameraOption1{};
inline constexpr std::span<const FieldMeta> kFields_NativeFrame3DLighting{};
inline constexpr std::array<FieldMeta, 23> kFields_NativeFrame3D = {{
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}},
    {"events", "events", FieldKind::Array, "NativeGameEvent", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 4096, -1, "", std::span<const std::string_view>{}},
    {"presentationEvents", "presentationEvents", FieldKind::Array, "NativePresentationEvent", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 8192, -1, "", std::span<const std::string_view>{}},
    {"hostRequests", "hostRequests", FieldKind::Array, "NativeSaveRequest", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 4, -1, "", std::span<const std::string_view>{}},
    {"queryResults", "queryResults", FieldKind::Array, "NativeFrame2DQueryResultsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 8192, -1, "", std::span<const std::string_view>{}},
    {"music", "music", FieldKind::Array, "NativePresentationEvent", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}},
    {"score", "score", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"health", "health", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"logs", "logs", FieldKind::Array, "NativeFrame2DLogsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"hud", "hud", FieldKind::Array, "NativeGameHudWidget", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}},
    {"dimension", "dimension", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"environment", "environment", FieldKind::Struct, "NativeGameEnvironment3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"presentation", "presentation", FieldKind::Struct, "NativeGamePresentation", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"ui", "ui", FieldKind::Struct, "NativeGameUiFrame", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"particles", "particles", FieldKind::Array, "NativeGameParticleSample", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 8192, -1, "", std::span<const std::string_view>{}},
    {"authoredOrder", "authoredOrder", FieldKind::Map, "int64_t", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"worldTransforms", "worldTransforms", FieldKind::Map, "NativeGameTransform", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"entities", "entities", FieldKind::Array, "NativeFrameEntity3D", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 20000, -1, "", std::span<const std::string_view>{}},
    {"camera", "camera", FieldKind::Variant, "NativeFrame3DCamera", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"lighting", "lighting", FieldKind::Struct, "NativeFrame3DLighting", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}},
    {"backgrounds", "backgrounds", FieldKind::Array, "NativeGame2dSceneBackgroundsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 0, -1, "", std::span<const std::string_view>{}},
}};

inline constexpr std::array<EnumMeta, 18> kAllEnums = {{
    {"NativeGameBodyType", kEnum_NativeGameBodyType},
    {"NativeGameColliderOption0Shape", kEnum_NativeGameColliderOption0Shape},
    {"NativeGameVisualPrimitiveShape", kEnum_NativeGameVisualPrimitiveShape},
    {"NativeGameMaterial3DAlphaMode", kEnum_NativeGameMaterial3DAlphaMode},
    {"NativeGameParticleEmitterSpace", kEnum_NativeGameParticleEmitterSpace},
    {"NativeGameParticleEmitterBlend", kEnum_NativeGameParticleEmitterBlend},
    {"NativeGameAssetKind", kEnum_NativeGameAssetKind},
    {"NativeGameUiTreeNodesItemTextAlign", kEnum_NativeGameUiTreeNodesItemTextAlign},
    {"NativeGameUiTreeNodesItemBarDirection", kEnum_NativeGameUiTreeNodesItemBarDirection},
    {"NativeGame2dEntityBody2dType", kEnum_NativeGame2dEntityBody2dType},
    {"NativeGame2dEntitySpriteBlend", kEnum_NativeGame2dEntitySpriteBlend},
    {"NativeGame2dEntitySpriteFaceMotion", kEnum_NativeGame2dEntitySpriteFaceMotion},
    {"NativeGame2dSceneBackgroundsItemMode", kEnum_NativeGame2dSceneBackgroundsItemMode},
    {"NativeGame2dSceneBackgroundsItemSampling", kEnum_NativeGame2dSceneBackgroundsItemSampling},
    {"NativeGame2dAssetSampling", kEnum_NativeGame2dAssetSampling},
    {"NativeSaveScope", kEnum_NativeSaveScope},
    {"NativeGameEventOption0Phase", kEnum_NativeGameEventOption0Phase},
    {"NativeGameParticleSampleBlend", kEnum_NativeGameParticleSampleBlend},
}};

inline constexpr std::array<StructMeta, 171> kAllStructs = {{
    {"NativeGameEnvironment3DAmbient", true, kFields_NativeGameEnvironment3DAmbient},
    {"NativeGameEnvironment3DFog", true, kFields_NativeGameEnvironment3DFog},
    {"NativeGameEnvironment3DShadowsCascades", true, kFields_NativeGameEnvironment3DShadowsCascades},
    {"NativeGameEnvironment3DShadows", true, kFields_NativeGameEnvironment3DShadows},
    {"NativeGameEnvironment3DSkyColor", true, kFields_NativeGameEnvironment3DSkyColor},
    {"NativeGameEnvironment3DSkyProcedural", true, kFields_NativeGameEnvironment3DSkyProcedural},
    {"NativeGameEnvironment3DPostProcessingBloom", true, kFields_NativeGameEnvironment3DPostProcessingBloom},
    {"NativeGameEnvironment3DPostProcessingVignette", true, kFields_NativeGameEnvironment3DPostProcessingVignette},
    {"NativeGameEnvironment3DPostProcessing", true, kFields_NativeGameEnvironment3DPostProcessing},
    {"NativeGameEnvironment3D", true, kFields_NativeGameEnvironment3D},
    {"NativeGameTransform", true, kFields_NativeGameTransform},
    {"NativeGameBehavior", true, kFields_NativeGameBehavior},
    {"NativeGamePrefabOverride", true, kFields_NativeGamePrefabOverride},
    {"NativeGameBody", true, kFields_NativeGameBody},
    {"NativeGameColliderOption0", true, kFields_NativeGameColliderOption0},
    {"NativeGameColliderOption1", true, kFields_NativeGameColliderOption1},
    {"NativeGameCharacter", true, kFields_NativeGameCharacter},
    {"NativeGameGameplay", true, kFields_NativeGameGameplay},
    {"NativeGameMaterial3D", true, kFields_NativeGameMaterial3D},
    {"NativeGameVisualPrimitive", true, kFields_NativeGameVisualPrimitive},
    {"NativeGameVisualModel", true, kFields_NativeGameVisualModel},
    {"NativeGameCamera3DProjection", true, kFields_NativeGameCamera3DProjection},
    {"NativeGameCamera3DBehavior", true, kFields_NativeGameCamera3DBehavior},
    {"NativeGameCamera3D", true, kFields_NativeGameCamera3D},
    {"NativeGameAnimator3D", true, kFields_NativeGameAnimator3D},
    {"NativeGameLight3DDirectional", true, kFields_NativeGameLight3DDirectional},
    {"NativeGameLight3DPoint", true, kFields_NativeGameLight3DPoint},
    {"NativeGameDecal3DSize", true, kFields_NativeGameDecal3DSize},
    {"NativeGameDecal3D", true, kFields_NativeGameDecal3D},
    {"NativeGameParticleEmitterBurstsItem", true, kFields_NativeGameParticleEmitterBurstsItem},
    {"NativeGameParticleEmitterShapePoint", true, kFields_NativeGameParticleEmitterShapePoint},
    {"NativeGameParticleEmitterShapeSphere", true, kFields_NativeGameParticleEmitterShapeSphere},
    {"NativeGameParticleEmitterShapeCone", true, kFields_NativeGameParticleEmitterShapeCone},
    {"NativeGameParticleEmitterShapeBoxSize", true, kFields_NativeGameParticleEmitterShapeBoxSize},
    {"NativeGameParticleEmitterShapeBox", true, kFields_NativeGameParticleEmitterShapeBox},
    {"NativeGameParticleEmitterLifetimeOption1", true, kFields_NativeGameParticleEmitterLifetimeOption1},
    {"NativeGameParticleEmitterSpeedOption1", true, kFields_NativeGameParticleEmitterSpeedOption1},
    {"NativeGameParticleEmitterSizeOption1", true, kFields_NativeGameParticleEmitterSizeOption1},
    {"NativeGameParticleEmitterRotationOption1", true, kFields_NativeGameParticleEmitterRotationOption1},
    {"NativeGameParticleEmitterSizeOverLifetimeItem", true, kFields_NativeGameParticleEmitterSizeOverLifetimeItem},
    {"NativeGameParticleEmitterOpacityOverLifetimeItem", true, kFields_NativeGameParticleEmitterOpacityOverLifetimeItem},
    {"NativeGameParticleEmitterColorOverLifetimeItem", true, kFields_NativeGameParticleEmitterColorOverLifetimeItem},
    {"NativeGameParticleEmitterGravity", true, kFields_NativeGameParticleEmitterGravity},
    {"NativeGameParticleRenderBillboard", true, kFields_NativeGameParticleRenderBillboard},
    {"NativeGameParticleRenderStretched", true, kFields_NativeGameParticleRenderStretched},
    {"NativeGameParticleRenderMesh", true, kFields_NativeGameParticleRenderMesh},
    {"NativeGameParticleEmitter", true, kFields_NativeGameParticleEmitter},
    {"NativeGameParticles", true, kFields_NativeGameParticles},
    {"NativeGameEntity", true, kFields_NativeGameEntity},
    {"NativeGameScene", true, kFields_NativeGameScene},
    {"NativeGamePrefab", true, kFields_NativeGamePrefab},
    {"NativeGameScript", true, kFields_NativeGameScript},
    {"NativeGameAssetImportSettings", true, kFields_NativeGameAssetImportSettings},
    {"NativeGameAsset", true, kFields_NativeGameAsset},
    {"NativeGameInputAction", true, kFields_NativeGameInputAction},
    {"NativeGameFixedCamera", true, kFields_NativeGameFixedCamera},
    {"NativeGameFirstPersonCamera", true, kFields_NativeGameFirstPersonCamera},
    {"NativeGamePresentation", true, kFields_NativeGamePresentation},
    {"NativeGameUiTreeNodesItemPanelAnchor", true, kFields_NativeGameUiTreeNodesItemPanelAnchor},
    {"NativeGameUiTreeNodesItemPanelOffset", true, kFields_NativeGameUiTreeNodesItemPanelOffset},
    {"NativeGameUiTreeNodesItemPanel", true, kFields_NativeGameUiTreeNodesItemPanel},
    {"NativeGameUiTreeNodesItemText", true, kFields_NativeGameUiTreeNodesItemText},
    {"NativeGameUiTreeNodesItemBar", true, kFields_NativeGameUiTreeNodesItemBar},
    {"NativeGameUiTree", true, kFields_NativeGameUiTree},
    {"NativeGameHudWidgetText", true, kFields_NativeGameHudWidgetText},
    {"NativeGameHudWidgetButton", true, kFields_NativeGameHudWidgetButton},
    {"NativeGame3dDocument", true, kFields_NativeGame3dDocument},
    {"NativeGame2dTransform", true, kFields_NativeGame2dTransform},
    {"NativeGame2dPrefabOverride", true, kFields_NativeGame2dPrefabOverride},
    {"NativeGame2dEntityBody2dVelocity", true, kFields_NativeGame2dEntityBody2dVelocity},
    {"NativeGame2dEntityBody2d", true, kFields_NativeGame2dEntityBody2d},
    {"NativeGame2dEntityCollider2d", true, kFields_NativeGame2dEntityCollider2d},
    {"NativeGame2dEntitySpriteFrame", true, kFields_NativeGame2dEntitySpriteFrame},
    {"NativeGame2dEntitySprite", true, kFields_NativeGame2dEntitySprite},
    {"NativeGame2dEntityAnimatorClipsValue", true, kFields_NativeGame2dEntityAnimatorClipsValue},
    {"NativeGame2dEntityAnimator", true, kFields_NativeGame2dEntityAnimator},
    {"NativeGame2dEntityTilemapTilesItem", true, kFields_NativeGame2dEntityTilemapTilesItem},
    {"NativeGame2dEntityTilemap", true, kFields_NativeGame2dEntityTilemap},
    {"NativeGame2dEntityCamera2d", true, kFields_NativeGame2dEntityCamera2d},
    {"NativeGame2dEntityLight2d", true, kFields_NativeGame2dEntityLight2d},
    {"NativeGame2dEntity", true, kFields_NativeGame2dEntity},
    {"NativeGame2dVector", true, kFields_NativeGame2dVector},
    {"NativeGame2dSceneLightingAmbient", true, kFields_NativeGame2dSceneLightingAmbient},
    {"NativeGame2dSceneLightingPointsItem", true, kFields_NativeGame2dSceneLightingPointsItem},
    {"NativeGame2dSceneLighting", true, kFields_NativeGame2dSceneLighting},
    {"NativeGame2dSceneBackgroundsItemParallax", true, kFields_NativeGame2dSceneBackgroundsItemParallax},
    {"NativeGame2dSceneBackgroundsItem", true, kFields_NativeGame2dSceneBackgroundsItem},
    {"NativeGame2dScene", true, kFields_NativeGame2dScene},
    {"NativeGame2dPrefab", true, kFields_NativeGame2dPrefab},
    {"NativeGame2dAssetPivot", true, kFields_NativeGame2dAssetPivot},
    {"NativeGame2dAssetTrim", true, kFields_NativeGame2dAssetTrim},
    {"NativeGame2dAsset", true, kFields_NativeGame2dAsset},
    {"NativeGame2dDocument", true, kFields_NativeGame2dDocument},
    {"NativeGameScriptCommandSpawn", true, kFields_NativeGameScriptCommandSpawn},
    {"NativeGameScriptCommandDespawn", true, kFields_NativeGameScriptCommandDespawn},
    {"NativeGameScriptCommandSetPosition", true, kFields_NativeGameScriptCommandSetPosition},
    {"NativeGameScriptCommandSetVelocity", true, kFields_NativeGameScriptCommandSetVelocity},
    {"NativeGameScriptCommandApplyImpulse", true, kFields_NativeGameScriptCommandApplyImpulse},
    {"NativeGameScriptCommandMove", true, kFields_NativeGameScriptCommandMove},
    {"NativeGameScriptCommandEmit", true, kFields_NativeGameScriptCommandEmit},
    {"NativeGameScriptCommandQuery", true, kFields_NativeGameScriptCommandQuery},
    {"NativeGameScriptCommandScore", true, kFields_NativeGameScriptCommandScore},
    {"NativeGameScriptCommandHealth", true, kFields_NativeGameScriptCommandHealth},
    {"NativeGameScriptCommandTransition", true, kFields_NativeGameScriptCommandTransition},
    {"NativeGameScriptCommandAudio", true, kFields_NativeGameScriptCommandAudio},
    {"NativeGameScriptCommandStopAudio", true, kFields_NativeGameScriptCommandStopAudio},
    {"NativeGameScriptCommandParticles", true, kFields_NativeGameScriptCommandParticles},
    {"NativeSaveCommand", true, kFields_NativeSaveCommand},
    {"NativeLoadCommand", true, kFields_NativeLoadCommand},
    {"NativeGameScriptCommandUi", true, kFields_NativeGameScriptCommandUi},
    {"NativeGameScriptCommandEmitParticles", true, kFields_NativeGameScriptCommandEmitParticles},
    {"NativeGameScriptCommandSetVisual", true, kFields_NativeGameScriptCommandSetVisual},
    {"NativeGame2dScriptCommandSpawn", true, kFields_NativeGame2dScriptCommandSpawn},
    {"NativeGame2dScriptCommandPlayAnimation", true, kFields_NativeGame2dScriptCommandPlayAnimation},
    {"NativeGame2dVisualOverride", true, kFields_NativeGame2dVisualOverride},
    {"NativeGame2dScriptCommandSetVisual", true, kFields_NativeGame2dScriptCommandSetVisual},
    {"NativeGame2dScriptCommandSetPosition", true, kFields_NativeGame2dScriptCommandSetPosition},
    {"NativeGame2dScriptCommandSetVelocity", true, kFields_NativeGame2dScriptCommandSetVelocity},
    {"NativeGame2dScriptCommandMove", true, kFields_NativeGame2dScriptCommandMove},
    {"NativeGame2dScriptCommandQuery", true, kFields_NativeGame2dScriptCommandQuery},
    {"NativeGame2dScriptCommandAudio", true, kFields_NativeGame2dScriptCommandAudio},
    {"NativeGame2dScriptCommandParticles", true, kFields_NativeGame2dScriptCommandParticles},
    {"NativeGameOperationAddScene", true, kFields_NativeGameOperationAddScene},
    {"NativeGameOperationRemoveScene", true, kFields_NativeGameOperationRemoveScene},
    {"NativeGameOperationAddEntity", true, kFields_NativeGameOperationAddEntity},
    {"NativeGameOperationUpdateEntity", true, kFields_NativeGameOperationUpdateEntity},
    {"NativeGameOperationRemoveEntity", true, kFields_NativeGameOperationRemoveEntity},
    {"NativeGameOperationCloneEntity", true, kFields_NativeGameOperationCloneEntity},
    {"NativeGameOperationAddPrefab", true, kFields_NativeGameOperationAddPrefab},
    {"NativeGameOperationRemovePrefab", true, kFields_NativeGameOperationRemovePrefab},
    {"NativeGameOperationSetScript", true, kFields_NativeGameOperationSetScript},
    {"NativeGameOperationRemoveScript", true, kFields_NativeGameOperationRemoveScript},
    {"NativeGameOperationSetAsset", true, kFields_NativeGameOperationSetAsset},
    {"NativeGameOperationRemoveAsset", true, kFields_NativeGameOperationRemoveAsset},
    {"NativeGameOperationSetInputActions", true, kFields_NativeGameOperationSetInputActions},
    {"NativeGameOperationSetTitle", true, kFields_NativeGameOperationSetTitle},
    {"NativeGameOperationReplaceDocument", true, kFields_NativeGameOperationReplaceDocument},
    {"NativeGameTransaction", true, kFields_NativeGameTransaction},
    {"NativeGame2dOperationSetAsset", true, kFields_NativeGame2dOperationSetAsset},
    {"NativeGame2dOperationAddScene", true, kFields_NativeGame2dOperationAddScene},
    {"NativeGame2dOperationAddEntity", true, kFields_NativeGame2dOperationAddEntity},
    {"NativeGame2dOperationUpdateEntity", true, kFields_NativeGame2dOperationUpdateEntity},
    {"NativeGame2dOperationAddPrefab", true, kFields_NativeGame2dOperationAddPrefab},
    {"NativeGame2dOperationReplaceDocument", true, kFields_NativeGame2dOperationReplaceDocument},
    {"NativeGame2dTransaction", true, kFields_NativeGame2dTransaction},
    {"NativeGameEventOption0", true, kFields_NativeGameEventOption0},
    {"NativeGameEventOption1", true, kFields_NativeGameEventOption1},
    {"NativeGameEventOption2", true, kFields_NativeGameEventOption2},
    {"NativeGameEventOption3", true, kFields_NativeGameEventOption3},
    {"NativePresentationEventOption0", true, kFields_NativePresentationEventOption0},
    {"NativePresentationEventOption1", true, kFields_NativePresentationEventOption1},
    {"NativePresentationEventOption2", true, kFields_NativePresentationEventOption2},
    {"NativePresentationEventOption3", true, kFields_NativePresentationEventOption3},
    {"NativeSaveRequestSave", true, kFields_NativeSaveRequestSave},
    {"NativeSaveRequestLoad", true, kFields_NativeSaveRequestLoad},
    {"NativeFrame2DQueryResultsItem", true, kFields_NativeFrame2DQueryResultsItem},
    {"NativeFrame2DLogsItem", true, kFields_NativeFrame2DLogsItem},
    {"NativeFrameEntity2DTouching", true, kFields_NativeFrameEntity2DTouching},
    {"NativeFrameEntity2D", true, kFields_NativeFrameEntity2D},
    {"NativeFrame2DCamera", true, kFields_NativeFrame2DCamera},
    {"NativeFrame2DLightingOption1", true, kFields_NativeFrame2DLightingOption1},
    {"NativeFrame2D", true, kFields_NativeFrame2D},
    {"NativeGameUiFrameInsets", true, kFields_NativeGameUiFrameInsets},
    {"NativeGameUiFrame", true, kFields_NativeGameUiFrame},
    {"NativeGameParticleSample", true, kFields_NativeGameParticleSample},
    {"NativeFrameEntity3DVisualModel", true, kFields_NativeFrameEntity3DVisualModel},
    {"NativeGame3dVisualOverride", true, kFields_NativeGame3dVisualOverride},
    {"NativeFrameEntity3D", true, kFields_NativeFrameEntity3D},
    {"NativeFrame3DCameraOption1", true, kFields_NativeFrame3DCameraOption1},
    {"NativeFrame3DLighting", true, kFields_NativeFrame3DLighting},
    {"NativeFrame3D", true, kFields_NativeFrame3D},
}};
}  // namespace detail

constexpr std::span<const EnumMeta> allEnums() noexcept { return detail::kAllEnums; }
constexpr std::span<const StructMeta> allStructs() noexcept { return detail::kAllStructs; }

constexpr std::optional<EnumMeta> findEnumMeta(std::string_view name) noexcept {
    for (const auto& entry : detail::kAllEnums) {
        if (entry.name == name) return entry;
    }
    return std::nullopt;
}

constexpr std::optional<StructMeta> findStructMeta(std::string_view name) noexcept {
    for (const auto& entry : detail::kAllStructs) {
        if (entry.name == name) return entry;
    }
    return std::nullopt;
}

}  // namespace nodetool::game::schema::reflect
