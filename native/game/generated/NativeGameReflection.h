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
    std::int16_t omittedBitIndex;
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

struct VariantOptionMeta {
    std::string_view structName;
    std::span<const std::string_view> discriminatorValues;
};

struct VariantMeta {
    std::string_view name;
    std::string_view discriminatorField;
    std::span<const VariantOptionMeta> options;
};

namespace detail {
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameBodyType = {std::string_view("static"), std::string_view("dynamic"), std::string_view("kinematic")};
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameColliderOption0Shape = {std::string_view("box"), std::string_view("sphere"), std::string_view("capsule")};
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameColliderSubShapeShape = {std::string_view("box"), std::string_view("sphere"), std::string_view("capsule")};
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameVisualPrimitiveShape = {std::string_view("box"), std::string_view("sphere"), std::string_view("capsule")};
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameMaterial3DAlphaMode = {std::string_view("opaque"), std::string_view("mask"), std::string_view("blend")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeGameParticleEmitterSpace = {std::string_view("world"), std::string_view("local")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeGameParticleEmitterBlend = {std::string_view("normal"), std::string_view("additive")};
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameReplicationOwnerMode = {std::string_view("server"), std::string_view("player"), std::string_view("none")};
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameReplicationPropertyValueType = {std::string_view("bool"), std::string_view("number"), std::string_view("string")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeGameReplicationPropertyAudience = {std::string_view("all"), std::string_view("owner")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeGameScriptLanguage = {std::string_view("js"), std::string_view("luau")};
inline constexpr std::array<std::string_view, 6> kEnum_NativeGameAssetKind = {std::string_view("model"), std::string_view("image"), std::string_view("audio"), std::string_view("font"), std::string_view("collider"), std::string_view("buffer")};
inline constexpr std::array<std::string_view, 3> kEnum_NativeGameUiTreeNodesItemTextAlign = {std::string_view("left"), std::string_view("center"), std::string_view("right")};
inline constexpr std::array<std::string_view, 4> kEnum_NativeGameUiTreeNodesItemBarDirection = {std::string_view("leftToRight"), std::string_view("rightToLeft"), std::string_view("bottomToTop"), std::string_view("topToBottom")};
inline constexpr std::array<std::string_view, 2> kEnum_NativeGameTouchControlsLayout = {std::string_view("twin_stick"), std::string_view("dpad_buttons")};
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
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, 0},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameEnvironment3DFog = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, 1},
    {"density", "density", FieldKind::Double, "double", false, false, true, "0.02", true, 0.000001, false, true, 10.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"baseHeight", "baseHeight", FieldKind::Double, "double", false, false, true, "0", true, -10000.0, false, true, 10000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"heightFalloff", "heightFalloff", FieldKind::Double, "double", false, false, true, "0.2", true, 0.000001, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"maxOpacity", "maxOpacity", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameEnvironment3DShadowsCascades = {{
    {"count", "count", FieldKind::Int, "int64_t", false, false, true, "3", true, 2.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"split", "split", FieldKind::Double, "double", false, false, true, "0.5", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"maxDistance", "maxDistance", FieldKind::Double, "double", false, false, true, "200", true, 0.0, true, true, 5000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameEnvironment3DShadows = {{
    {"enabled", "enabled", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"mapSize", "mapSize", FieldKind::Variant, "NativeGameEnvironment3DShadowsMapSize", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"extent", "extent", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"cascades", "cascades", FieldKind::Struct, "NativeGameEnvironment3DShadowsCascades", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 1> kFields_NativeGameEnvironment3DSkyColor = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameEnvironment3DSkyProcedural = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"sunEntityId", "sunEntityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"turbidity", "turbidity", FieldKind::Double, "double", false, false, true, "10", true, 1.0, false, true, 20.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"rayleigh", "rayleigh", FieldKind::Double, "double", false, false, true, "2", true, 0.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"groundColor", "groundColor", FieldKind::String, "string", false, false, true, "\"#3d3a36\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, 3},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 8.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameEnvironment3DPostProcessingBloom = {{
    {"threshold", "threshold", FieldKind::Double, "double", false, false, true, "0.85", true, 0.0, false, true, 8.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"softness", "softness", FieldKind::Double, "double", false, false, true, "0.1", true, 0.0, false, true, 0.5, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"radius", "radius", FieldKind::Double, "double", false, false, true, "0.4", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameEnvironment3DPostProcessingVignette = {{
    {"intensity", "intensity", FieldKind::Double, "double", false, false, true, "0.4", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"radius", "radius", FieldKind::Double, "double", false, false, true, "0.5", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"softness", "softness", FieldKind::Double, "double", false, false, true, "0.5", true, 0.01, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameEnvironment3DPostProcessing = {{
    {"enabled", "enabled", FieldKind::Bool, "bool", false, false, true, "true", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"exposure", "exposure", FieldKind::Double, "double", false, false, true, "1", true, 0.03125, false, true, 16.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"toneMapping", "toneMapping", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"bloom", "bloom", FieldKind::Struct, "NativeGameEnvironment3DPostProcessingBloom", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"vignette", "vignette", FieldKind::Struct, "NativeGameEnvironment3DPostProcessingVignette", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"antialias", "antialias", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameEnvironment3D = {{
    {"background", "background", FieldKind::String, "string", false, false, true, "\"#202838\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, 0},
    {"ambient", "ambient", FieldKind::Struct, "NativeGameEnvironment3DAmbient", false, false, true, "{\"color\":\"#ffffff\",\"intensity\":0.5}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"fog", "fog", FieldKind::Struct, "NativeGameEnvironment3DFog", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"shadows", "shadows", FieldKind::Struct, "NativeGameEnvironment3DShadows", false, false, true, "{\"enabled\":true,\"mapSize\":1024,\"extent\":30}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"sky", "sky", FieldKind::Variant, "NativeGameEnvironment3DSky", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"postProcessing", "postProcessing", FieldKind::Struct, "NativeGameEnvironment3DPostProcessing", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 13> kFields_NativeGameJoint3D = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"entityA", "entityA", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 2},
    {"entityB", "entityB", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"anchorA", "anchorA", FieldKind::Tuple, "double", false, false, true, "[0,0,0]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 3},
    {"anchorB", "anchorB", FieldKind::Tuple, "double", false, false, true, "[0,0,0]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 4},
    {"axisA", "axisA", FieldKind::Tuple, "double", false, false, true, "[0,1,0]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 5},
    {"axisB", "axisB", FieldKind::Tuple, "double", false, false, true, "[0,1,0]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 6},
    {"minAngle", "minAngle", FieldKind::Double, "double", true, false, false, "", true, -6.283185307179586, false, true, 6.283185307179586, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"maxAngle", "maxAngle", FieldKind::Double, "double", true, false, false, "", true, -6.283185307179586, false, true, 6.283185307179586, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"motorEnabled", "motorEnabled", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"motorTargetVelocity", "motorTargetVelocity", FieldKind::Double, "double", true, false, false, "", true, -1000.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"maxMotorTorque", "maxMotorTorque", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameTransform = {{
    {"position", "position", FieldKind::Tuple, "double", false, false, true, "[0,0,0]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 0},
    {"rotation", "rotation", FieldKind::Tuple, "double", false, false, true, "[0,0,0,1]", false, 0.0, false, false, 0.0, false, -1, -1, 4, "", std::span<const std::string_view>{}, 1},
    {"scale", "scale", FieldKind::Tuple, "double", false, false, true, "[1,1,1]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGameBehavior = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"scriptId", "scriptId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"props", "props", FieldKind::Map, "json", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"maxCommands", "maxCommands", FieldKind::Int, "int64_t", false, false, true, "128", true, 1.0, false, true, 1024.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"maxTickMs", "maxTickMs", FieldKind::Double, "double", false, false, true, "20", true, 0.0, true, true, 20.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"maxStateBytes", "maxStateBytes", FieldKind::Int, "int64_t", false, false, true, "65536", true, 1.0, false, true, 1048576.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
    {"maxTimers", "maxTimers", FieldKind::Int, "int64_t", false, false, true, "32", true, 0.0, false, true, 128.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 6},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGamePrefabOverride = {{
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"name", "name", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, -1},
    {"transform", "transform", FieldKind::Struct, "NativeGameTransform", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"props", "props", FieldKind::Map, "json", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"behaviors", "behaviors", FieldKind::Array, "NativeGameBehavior", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, -1},
    {"assetIds", "assetIds", FieldKind::Array, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 11> kFields_NativeGameBody = {{
    {"type", "type", FieldKind::Enum, "NativeGameBodyType", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameBodyType, 0},
    {"mass", "mass", FieldKind::Double, "double", false, false, true, "1", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"velocity", "velocity", FieldKind::Tuple, "double", false, false, true, "[0,0,0]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 2},
    {"materialId", "materialId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"friction", "friction", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"restitution", "restitution", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"linearDamping", "linearDamping", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"angularDamping", "angularDamping", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"density", "density", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"angularVelocity", "angularVelocity", FieldKind::Tuple, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, -1},
    {"ccd", "ccd", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGameColliderOption0 = {{
    {"shape", "shape", FieldKind::Enum, "NativeGameColliderOption0Shape", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameColliderOption0Shape, 0},
    {"halfExtents", "halfExtents", FieldKind::Tuple, "double", false, false, true, "[0.5,0.5,0.5]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 1},
    {"radius", "radius", FieldKind::Double, "double", false, false, true, "0.5", true, 0.0, true, true, 10000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"halfHeight", "halfHeight", FieldKind::Double, "double", false, false, true, "0.5", true, 0.0, true, true, 10000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"sensor", "sensor", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"layer", "layer", FieldKind::Int, "int64_t", false, false, true, "0", true, 0.0, false, true, 15.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
    {"mask", "mask", FieldKind::Int, "int64_t", false, false, true, "65535", true, 0.0, false, true, 65535.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 6},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameColliderOption1 = {{
    {"shape", "shape", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"vertices", "vertices", FieldKind::Array, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, 3, 100000, -1, "", std::span<const std::string_view>{}, 1},
    {"indices", "indices", FieldKind::Array, "int64_t", false, false, false, "", false, 0.0, false, false, 0.0, false, 3, 300000, -1, "", std::span<const std::string_view>{}, 2},
    {"sensor", "sensor", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"layer", "layer", FieldKind::Int, "int64_t", false, false, true, "0", true, 0.0, false, true, 15.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"mask", "mask", FieldKind::Int, "int64_t", false, false, true, "65535", true, 0.0, false, true, 65535.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameColliderSubShape = {{
    {"shape", "shape", FieldKind::Enum, "NativeGameColliderSubShapeShape", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameColliderSubShapeShape, 0},
    {"position", "position", FieldKind::Tuple, "double", false, false, true, "[0,0,0]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 1},
    {"rotation", "rotation", FieldKind::Tuple, "double", false, false, true, "[0,0,0,1]", false, 0.0, false, false, 0.0, false, -1, -1, 4, "", std::span<const std::string_view>{}, 2},
    {"halfExtents", "halfExtents", FieldKind::Tuple, "double", false, false, true, "[0.5,0.5,0.5]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 3},
    {"radius", "radius", FieldKind::Double, "double", false, false, true, "0.5", true, 0.0, true, true, 10000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"halfHeight", "halfHeight", FieldKind::Double, "double", false, false, true, "0.5", true, 0.0, true, true, 10000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameColliderOption2 = {{
    {"shape", "shape", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"shapes", "shapes", FieldKind::Array, "NativeGameColliderSubShape", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, 1},
    {"sensor", "sensor", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"layer", "layer", FieldKind::Int, "int64_t", false, false, true, "0", true, 0.0, false, true, 15.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"mask", "mask", FieldKind::Int, "int64_t", false, false, true, "65535", true, 0.0, false, true, 65535.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameCharacterMotor = {{
    {"acceleration", "acceleration", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"braking", "braking", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"airControl", "airControl", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"maxSlopeDegrees", "maxSlopeDegrees", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 89.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"inheritPlatformVelocity", "inheritPlatformVelocity", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameCharacter = {{
    {"speed", "speed", FieldKind::Double, "double", false, false, true, "5", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"jumpSpeed", "jumpSpeed", FieldKind::Double, "double", false, false, true, "6", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"maxSlopeDegrees", "maxSlopeDegrees", FieldKind::Double, "double", false, false, true, "45", true, 0.0, false, true, 89.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"stepHeight", "stepHeight", FieldKind::Double, "double", false, false, true, "0.3", true, 0.0, false, true, 10.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"motor", "motor", FieldKind::Struct, "NativeGameCharacterMotor", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameGameplay = {{
    {"health", "health", FieldKind::Double, "double", false, false, true, "100", true, 0.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"scoreValue", "scoreValue", FieldKind::Double, "double", false, false, true, "0", true, -1000000.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"collectible", "collectible", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"lifetimeTicks", "lifetimeTicks", FieldKind::Int, "int64_t", true, false, false, "", true, 1.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGameMaterial3D = {{
    {"color", "color", FieldKind::String, "string", false, false, true, "\"#ffffff\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, 0},
    {"metalness", "metalness", FieldKind::Double, "double", false, false, true, "0", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"roughness", "roughness", FieldKind::Double, "double", false, false, true, "0.8", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"opacity", "opacity", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"emissive", "emissive", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, -1},
    {"alphaMode", "alphaMode", FieldKind::Enum, "NativeGameMaterial3DAlphaMode", false, false, true, "\"opaque\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameMaterial3DAlphaMode, 4},
    {"alphaCutoff", "alphaCutoff", FieldKind::Double, "double", false, false, true, "0.5", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGameVisualPrimitive = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"shape", "shape", FieldKind::Enum, "NativeGameVisualPrimitiveShape", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameVisualPrimitiveShape, 1},
    {"color", "color", FieldKind::Tuple, "double", false, false, true, "[0.7,0.7,0.7,1]", false, 0.0, false, false, 0.0, false, -1, -1, 4, "", std::span<const std::string_view>{}, 2},
    {"size", "size", FieldKind::Tuple, "double", false, false, true, "[1,1,1]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 3},
    {"material", "material", FieldKind::Struct, "NativeGameMaterial3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"castShadow", "castShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"receiveShadow", "receiveShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameVisualModel = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"cameraRelative", "cameraRelative", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"castShadow", "castShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"receiveShadow", "receiveShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameCamera3DProjection = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"fov", "fov", FieldKind::Double, "double", false, false, true, "60", true, 0.0, true, true, 179.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"near", "near", FieldKind::Double, "double", false, false, true, "0.1", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"far", "far", FieldKind::Double, "double", false, false, true, "1000", true, 0.0, true, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 1> kFields_NativeGameCamera3DBehavior = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameCamera3D = {{
    {"projection", "projection", FieldKind::Struct, "NativeGameCamera3DProjection", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"behavior", "behavior", FieldKind::Struct, "NativeGameCamera3DBehavior", false, false, true, "{\"kind\":\"fixed\"}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameAnimator3D = {{
    {"clips", "clips", FieldKind::Map, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"initialClip", "initialClip", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, 1},
    {"playbackRate", "playbackRate", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 8.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, true, "true", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameLight3DDirectional = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, 1},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"castShadow", "castShadow", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"shadowBias", "shadowBias", FieldKind::Double, "double", true, false, false, "", true, -0.01, false, true, 0.01, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"shadowNormalBias", "shadowNormalBias", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 8> kFields_NativeGameLight3DPoint = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, 1},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"range", "range", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"decay", "decay", FieldKind::Double, "double", false, false, true, "2", true, 0.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"castShadow", "castShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"shadowBias", "shadowBias", FieldKind::Double, "double", true, false, false, "", true, -0.01, false, true, 0.01, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"shadowNormalBias", "shadowNormalBias", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameDecal3DSize = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, 0.001, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, 0.001, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"z", "z", FieldKind::Double, "double", false, false, false, "", true, 0.001, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameDecal3D = {{
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"receiverId", "receiverId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"size", "size", FieldKind::Struct, "NativeGameDecal3DSize", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"opacity", "opacity", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"renderOrder", "renderOrder", FieldKind::Int, "int64_t", false, false, true, "0", true, 0.0, false, true, 31.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameParticleEmitterBurstsItem = {{
    {"time", "time", FieldKind::Double, "double", false, false, true, "0", true, 0.0, false, true, 600.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"count", "count", FieldKind::Int, "int64_t", false, false, false, "", true, 1.0, false, true, 1024.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"cycles", "cycles", FieldKind::Int, "int64_t", false, false, true, "1", true, 1.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"interval", "interval", FieldKind::Double, "double", false, false, true, "0.1", true, 0.01, false, true, 60.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 1> kFields_NativeGameParticleEmitterShapePoint = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameParticleEmitterShapeSphere = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"radius", "radius", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"fromSurface", "fromSurface", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameParticleEmitterShapeCone = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"angle", "angle", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 90.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"radius", "radius", FieldKind::Double, "double", false, false, true, "0", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameParticleEmitterShapeBoxSize = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"z", "z", FieldKind::Double, "double", false, false, true, "0", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterShapeBox = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"size", "size", FieldKind::Struct, "NativeGameParticleEmitterShapeBoxSize", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterLifetimeOption1 = {{
    {"min", "min", FieldKind::Double, "double", false, false, false, "", true, 0.01, false, true, 60.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"max", "max", FieldKind::Double, "double", false, false, false, "", true, 0.01, false, true, 60.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterSpeedOption1 = {{
    {"min", "min", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"max", "max", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterSizeOption1 = {{
    {"min", "min", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"max", "max", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterRotationOption1 = {{
    {"min", "min", FieldKind::Double, "double", false, false, false, "", true, -1000000.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"max", "max", FieldKind::Double, "double", false, false, false, "", true, -1000000.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterSizeOverLifetimeItem = {{
    {"t", "t", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"value", "value", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterOpacityOverLifetimeItem = {{
    {"t", "t", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"value", "value", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameParticleEmitterColorOverLifetimeItem = {{
    {"t", "t", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameParticleEmitterGravity = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, -1000.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, -1000.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"z", "z", FieldKind::Double, "double", false, false, true, "0", true, -1000.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 1> kFields_NativeGameParticleRenderBillboard = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameParticleRenderStretched = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"length", "length", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"speedScale", "speedScale", FieldKind::Double, "double", false, false, true, "0.1", true, 0.0, false, true, 10.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameParticleRenderMesh = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"shape", "shape", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"align", "align", FieldKind::String, "string", false, false, true, "\"world\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 25> kFields_NativeGameParticleEmitter = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, 0},
    {"playOnStart", "playOnStart", FieldKind::Bool, "bool", false, false, true, "true", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"duration", "duration", FieldKind::Double, "double", false, false, true, "1", true, 0.01, false, true, 600.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, true, "true", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"rate", "rate", FieldKind::Double, "double", false, false, true, "10", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"bursts", "bursts", FieldKind::Array, "NativeGameParticleEmitterBurstsItem", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 8, -1, "", std::span<const std::string_view>{}, 5},
    {"maxParticles", "maxParticles", FieldKind::Int, "int64_t", false, false, true, "256", true, 1.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 6},
    {"shape", "shape", FieldKind::Variant, "NativeGameParticleEmitterShape", false, false, true, "{\"kind\":\"point\"}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 7},
    {"space", "space", FieldKind::Enum, "NativeGameParticleEmitterSpace", false, false, true, "\"world\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameParticleEmitterSpace, 8},
    {"lifetime", "lifetime", FieldKind::Variant, "NativeGameParticleEmitterLifetime", false, false, true, "1", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 9},
    {"speed", "speed", FieldKind::Variant, "NativeGameParticleEmitterSpeed", false, false, true, "1", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 10},
    {"size", "size", FieldKind::Variant, "NativeGameParticleEmitterSize", false, false, true, "0.1", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 11},
    {"rotation", "rotation", FieldKind::Variant, "NativeGameParticleEmitterRotation", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 12},
    {"angularVelocity", "angularVelocity", FieldKind::Variant, "NativeGameParticleEmitterRotation", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 13},
    {"color", "color", FieldKind::String, "string", false, false, true, "\"#ffffff\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, 14},
    {"opacity", "opacity", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 15},
    {"sizeOverLifetime", "sizeOverLifetime", FieldKind::Array, "NativeGameParticleEmitterSizeOverLifetimeItem", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 16, -1, "", std::span<const std::string_view>{}, -1},
    {"opacityOverLifetime", "opacityOverLifetime", FieldKind::Array, "NativeGameParticleEmitterOpacityOverLifetimeItem", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 16, -1, "", std::span<const std::string_view>{}, -1},
    {"colorOverLifetime", "colorOverLifetime", FieldKind::Array, "NativeGameParticleEmitterColorOverLifetimeItem", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 8, -1, "", std::span<const std::string_view>{}, -1},
    {"gravity", "gravity", FieldKind::Struct, "NativeGameParticleEmitterGravity", false, false, true, "{\"x\":0,\"y\":0,\"z\":0}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 16},
    {"drag", "drag", FieldKind::Double, "double", false, false, true, "0", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 17},
    {"blend", "blend", FieldKind::Enum, "NativeGameParticleEmitterBlend", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameParticleEmitterBlend, -1},
    {"unlit", "unlit", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"render", "render", FieldKind::Variant, "NativeGameParticleRender", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"softness", "softness", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 1> kFields_NativeGameParticles = {{
    {"emitters", "emitters", FieldKind::Array, "NativeGameParticleEmitter", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 8, -1, "", std::span<const std::string_view>{}, 0},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGamePlayerSpawn = {{
    {"slot", "slot", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 255.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"team", "team", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameReplicationProperty = {{
    {"key", "key", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, 0},
    {"valueType", "valueType", FieldKind::Enum, "NativeGameReplicationPropertyValueType", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameReplicationPropertyValueType, 1},
    {"audience", "audience", FieldKind::Enum, "NativeGameReplicationPropertyAudience", false, false, true, "\"all\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameReplicationPropertyAudience, 2},
    {"maxBytes", "maxBytes", FieldKind::Int, "int64_t", true, false, false, "", true, 1.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameReplication = {{
    {"replicated", "replicated", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"ownerMode", "ownerMode", FieldKind::Enum, "NativeGameReplicationOwnerMode", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameReplicationOwnerMode, -1},
    {"priority", "priority", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"properties", "properties", FieldKind::Array, "NativeGameReplicationProperty", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 64, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 21> kFields_NativeGameEntity = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Entity\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 1},
    {"parentId", "parentId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"prefabId", "prefabId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"prefabOverrides", "prefabOverrides", FieldKind::Array, "NativeGamePrefabOverride", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}, 2},
    {"body", "body", FieldKind::Struct, "NativeGameBody", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"collider", "collider", FieldKind::Variant, "NativeGameCollider", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"character", "character", FieldKind::Struct, "NativeGameCharacter", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"gameplay", "gameplay", FieldKind::Struct, "NativeGameGameplay", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"visual", "visual", FieldKind::Variant, "NativeGameVisual", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"camera3d", "camera3d", FieldKind::Struct, "NativeGameCamera3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"animator3d", "animator3d", FieldKind::Struct, "NativeGameAnimator3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"light3d", "light3d", FieldKind::Variant, "NativeGameLight3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"decal3d", "decal3d", FieldKind::Struct, "NativeGameDecal3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"particles", "particles", FieldKind::Struct, "NativeGameParticles", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"transform", "transform", FieldKind::Struct, "NativeGameTransform", false, false, true, "{\"position\":[0,0,0],\"rotation\":[0,0,0,1],\"scale\":[1,1,1]}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"playerSpawn", "playerSpawn", FieldKind::Struct, "NativeGamePlayerSpawn", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"replication", "replication", FieldKind::Struct, "NativeGameReplication", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"props", "props", FieldKind::Map, "json", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"assetIds", "assetIds", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, 5},
    {"behaviors", "behaviors", FieldKind::Array, "NativeGameBehavior", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, 6},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGameScene = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Scene\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 1},
    {"gravity", "gravity", FieldKind::Tuple, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, -1},
    {"environment", "environment", FieldKind::Struct, "NativeGameEnvironment3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"activeCameraId", "activeCameraId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"joints", "joints", FieldKind::Array, "NativeGameJoint3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 1024, -1, "", std::span<const std::string_view>{}, -1},
    {"entities", "entities", FieldKind::Array, "NativeGameEntity", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 100000, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGamePrefab = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Prefab\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 1},
    {"entities", "entities", FieldKind::Array, "NativeGameEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 10000, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameScript = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"language", "language", FieldKind::Enum, "NativeGameScriptLanguage", false, false, true, "\"js\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameScriptLanguage, 1},
    {"source", "source", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 1048576, -1, "", std::span<const std::string_view>{}, 2},
    {"stateVersion", "stateVersion", FieldKind::Int, "int64_t", false, false, true, "1", true, 1.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameAssetImportSettings = {{
    {"maxVertices", "maxVertices", FieldKind::Int, "int64_t", false, false, true, "100000", true, 1.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"maxIndices", "maxIndices", FieldKind::Int, "int64_t", false, false, true, "300000", true, 1.0, false, true, 3000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"maxNodes", "maxNodes", FieldKind::Int, "int64_t", false, false, true, "1000", true, 1.0, false, true, 10000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGameAsset = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"kind", "kind", FieldKind::Enum, "NativeGameAssetKind", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameAssetKind, 1},
    {"digest", "digest", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-f0-9]{64}$", std::span<const std::string_view>{}, 2},
    {"path", "path", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 4096, -1, "", std::span<const std::string_view>{}, 3},
    {"size", "size", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 2147483647.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"dependencies", "dependencies", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 1024, -1, "", std::span<const std::string_view>{}, 5},
    {"importSettings", "importSettings", FieldKind::Struct, "NativeGameAssetImportSettings", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameInputAction = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"bindings", "bindings", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 32, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameFixedCamera = {{
    {"position", "position", FieldKind::Tuple, "double", false, false, true, "[6,5,8]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 0},
    {"target", "target", FieldKind::Tuple, "double", false, false, true, "[0,0,0]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 1},
    {"fov", "fov", FieldKind::Double, "double", false, false, true, "60", true, 1.0, false, true, 179.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"up", "up", FieldKind::Tuple, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, -1},
    {"near", "near", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"far", "far", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 11> kFields_NativeGameFirstPersonCamera = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"targetId", "targetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"offset", "offset", FieldKind::Tuple, "double", false, false, true, "[0,0.65,0]", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 2},
    {"yaw", "yaw", FieldKind::Double, "double", false, false, true, "0", true, -1000000.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"pitch", "pitch", FieldKind::Double, "double", false, false, true, "0", true, -1.55, false, true, 1.55, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"sensitivity", "sensitivity", FieldKind::Double, "double", false, false, true, "0.002", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
    {"minPitch", "minPitch", FieldKind::Double, "double", false, false, true, "-1.3", true, -1.55, false, true, 1.55, false, -1, -1, -1, "", std::span<const std::string_view>{}, 6},
    {"maxPitch", "maxPitch", FieldKind::Double, "double", false, false, true, "1.3", true, -1.55, false, true, 1.55, false, -1, -1, -1, "", std::span<const std::string_view>{}, 7},
    {"fov", "fov", FieldKind::Double, "double", false, false, true, "78", true, 1.0, false, true, 179.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 8},
    {"near", "near", FieldKind::Double, "double", false, false, true, "0.03", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 9},
    {"far", "far", FieldKind::Double, "double", false, false, true, "160", true, 0.0, true, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 10},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGamePresentation = {{
    {"aspectRatio", "aspectRatio", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"hudWidth", "hudWidth", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"hudHeight", "hudHeight", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameUiTreeNodesItemPanelAnchor = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameUiTreeNodesItemPanelOffset = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, -4096.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, -4096.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 12> kFields_NativeGameUiTreeNodesItemPanel = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, 1},
    {"parent", "parent", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, -1},
    {"anchor", "anchor", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelAnchor", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"pivot", "pivot", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelAnchor", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"offset", "offset", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelOffset", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"width", "width", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"height", "height", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"visible", "visible", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"opacity", "opacity", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"color", "color", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, -1},
    {"cornerRadius", "cornerRadius", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 256.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 15> kFields_NativeGameUiTreeNodesItemText = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, 1},
    {"parent", "parent", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, -1},
    {"anchor", "anchor", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelAnchor", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"pivot", "pivot", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelAnchor", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"offset", "offset", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelOffset", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"width", "width", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"height", "height", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"visible", "visible", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"opacity", "opacity", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"size", "size", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 256.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"color", "color", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, -1},
    {"fontId", "fontId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, -1},
    {"text", "text", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 2},
    {"align", "align", FieldKind::Enum, "NativeGameUiTreeNodesItemTextAlign", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameUiTreeNodesItemTextAlign, -1},
}};
inline constexpr std::array<FieldMeta, 15> kFields_NativeGameUiTreeNodesItemBar = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, 1},
    {"parent", "parent", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, -1},
    {"anchor", "anchor", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelAnchor", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"pivot", "pivot", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelAnchor", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"offset", "offset", FieldKind::Struct, "NativeGameUiTreeNodesItemPanelOffset", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"width", "width", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"height", "height", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"visible", "visible", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"opacity", "opacity", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"value", "value", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"max", "max", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"color", "color", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, -1},
    {"background", "background", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, -1},
    {"direction", "direction", FieldKind::Enum, "NativeGameUiTreeNodesItemBarDirection", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameUiTreeNodesItemBarDirection, -1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameUiTree = {{
    {"safeArea", "safeArea", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"nodes", "nodes", FieldKind::Array, "NativeGameUiTreeNodesItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 0},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameHudWidgetText = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"bounds", "bounds", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 4, "", std::span<const std::string_view>{}, 2},
    {"text", "text", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 4096, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameHudWidgetButton = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"bounds", "bounds", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 4, "", std::span<const std::string_view>{}, 2},
    {"text", "text", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 3},
    {"action", "action", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 4},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameMultiplayerConfig = {{
    {"enabled", "enabled", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"maxPlayers", "maxPlayers", FieldKind::Int, "int64_t", false, false, true, "4", true, 1.0, false, true, 16.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"tickRate", "tickRate", FieldKind::Int, "int64_t", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"snapshotRate", "snapshotRate", FieldKind::Int, "int64_t", false, false, true, "20", true, 1.0, false, true, 60.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"reconnectGraceSeconds", "reconnectGraceSeconds", FieldKind::Double, "double", false, false, true, "30", true, 0.0, false, true, 300.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"endpoint", "endpoint", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 2048, -1, "^(wss?|https?):\\/\\/\\S+$", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGamePhysicsMaterial = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"friction", "friction", FieldKind::Double, "double", false, false, true, "0.5", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"restitution", "restitution", FieldKind::Double, "double", false, false, true, "0", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"linearDamping", "linearDamping", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"angularDamping", "angularDamping", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameTouchButtonPosition = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameTouchButton = {{
    {"action", "action", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"label", "label", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, 1},
    {"position", "position", FieldKind::Struct, "NativeGameTouchButtonPosition", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameTouchControls = {{
    {"enabled", "enabled", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"layout", "layout", FieldKind::Enum, "NativeGameTouchControlsLayout", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameTouchControlsLayout, -1},
    {"deadzone", "deadzone", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 0.95, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"lookSensitivity", "lookSensitivity", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"buttons", "buttons", FieldKind::Array, "NativeGameTouchButton", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 16, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 20> kFields_NativeGame3dDocument = {{
    {"schemaVersion", "schemaVersion", FieldKind::Int, "int64_t", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"engine", "engine", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"dimension", "dimension", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 3},
    {"title", "title", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 256, -1, "", std::span<const std::string_view>{}, 4},
    {"revision", "revision", FieldKind::Int, "int64_t", false, false, true, "0", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
    {"initialSceneId", "initialSceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 6},
    {"gravity", "gravity", FieldKind::Tuple, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, -1},
    {"scenes", "scenes", FieldKind::Array, "NativeGameScene", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 1024, -1, "", std::span<const std::string_view>{}, 7},
    {"prefabs", "prefabs", FieldKind::Array, "NativeGamePrefab", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}, 8},
    {"scripts", "scripts", FieldKind::Array, "NativeGameScript", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}, 9},
    {"assets", "assets", FieldKind::Array, "NativeGameAsset", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 100000, -1, "", std::span<const std::string_view>{}, 10},
    {"inputActions", "inputActions", FieldKind::Array, "NativeGameInputAction", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 11},
    {"camera", "camera", FieldKind::Variant, "NativeGameCamera", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"presentation", "presentation", FieldKind::Struct, "NativeGamePresentation", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"ui", "ui", FieldKind::Struct, "NativeGameUiTree", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"hud", "hud", FieldKind::Array, "NativeGameHudWidget", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 12},
    {"multiplayer", "multiplayer", FieldKind::Struct, "NativeGameMultiplayerConfig", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"physicsMaterials", "physicsMaterials", FieldKind::Array, "NativeGamePhysicsMaterial", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, -1},
    {"touchControls", "touchControls", FieldKind::Struct, "NativeGameTouchControls", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGame2dTransform = {{
    {"x", "x", FieldKind::Double, "double", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Double, "double", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"rotation", "rotation", FieldKind::Double, "double", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"scaleX", "scaleX", FieldKind::Double, "double", false, false, true, "1", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"scaleY", "scaleY", FieldKind::Double, "double", false, false, true, "1", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGame2dPrefabOverride = {{
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"name", "name", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, -1},
    {"transform", "transform", FieldKind::Struct, "NativeGame2dTransform", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"props", "props", FieldKind::Map, "json", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"behaviors", "behaviors", FieldKind::Array, "NativeGameBehavior", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, -1},
    {"assetIds", "assetIds", FieldKind::Array, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dEntityBody2dVelocity = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dEntityBody2d = {{
    {"type", "type", FieldKind::Enum, "NativeGame2dEntityBody2dType", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGame2dEntityBody2dType, 0},
    {"velocity", "velocity", FieldKind::Struct, "NativeGame2dEntityBody2dVelocity", false, false, true, "{\"x\":0,\"y\":0}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"gravityScale", "gravityScale", FieldKind::Double, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGame2dEntityCollider2d = {{
    {"width", "width", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"height", "height", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"sensor", "sensor", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"category", "category", FieldKind::Int, "int64_t", false, false, true, "1", true, 0.0, false, true, 4294967295.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"mask", "mask", FieldKind::Int, "int64_t", false, false, true, "4294967295", true, 0.0, false, true, 4294967295.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"oneWay", "oneWay", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGame2dEntitySpriteFrame = {{
    {"x", "x", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"width", "width", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"height", "height", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 11> kFields_NativeGame2dEntitySprite = {{
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"width", "width", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"height", "height", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"layer", "layer", FieldKind::Int, "int64_t", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"frame", "frame", FieldKind::Struct, "NativeGame2dEntitySpriteFrame", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"tint", "tint", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"opacity", "opacity", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"blend", "blend", FieldKind::Enum, "NativeGame2dEntitySpriteBlend", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGame2dEntitySpriteBlend, -1},
    {"unlit", "unlit", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"flipX", "flipX", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"faceMotion", "faceMotion", FieldKind::Enum, "NativeGame2dEntitySpriteFaceMotion", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGame2dEntitySpriteFaceMotion, -1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dEntityAnimatorClipsValue = {{
    {"frames", "frames", FieldKind::Array, "NativeGame2dEntitySpriteFrame", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"ticksPerFrame", "ticksPerFrame", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, true, "true", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGame2dEntityAnimator = {{
    {"frames", "frames", FieldKind::Array, "NativeGame2dEntitySpriteFrame", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"ticksPerFrame", "ticksPerFrame", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, true, "true", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"clips", "clips", FieldKind::Map, "NativeGame2dEntityAnimatorClipsValue", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGame2dEntityTilemapTilesItem = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"width", "width", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"height", "height", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"frame", "frame", FieldKind::Struct, "NativeGame2dEntitySpriteFrame", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"solid", "solid", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"oneWay", "oneWay", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGame2dEntityTilemap = {{
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"tiles", "tiles", FieldKind::Array, "NativeGame2dEntityTilemapTilesItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"layer", "layer", FieldKind::Int, "int64_t", false, false, true, "0", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"solid", "solid", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"category", "category", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 4294967295.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"mask", "mask", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 4294967295.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dEntityCamera2d = {{
    {"zoom", "zoom", FieldKind::Double, "double", false, false, true, "1", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"width", "width", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"height", "height", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGame2dEntityLight2d = {{
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, 0},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"radius", "radius", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"falloff", "falloff", FieldKind::Double, "double", false, false, true, "1", true, 0.5, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"offset", "offset", FieldKind::Struct, "NativeGame2dEntityBody2dVelocity", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 19> kFields_NativeGame2dEntity = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Entity\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 1},
    {"parentId", "parentId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"prefabId", "prefabId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"prefabOverrides", "prefabOverrides", FieldKind::Array, "NativeGame2dPrefabOverride", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}, 2},
    {"transform", "transform", FieldKind::Struct, "NativeGame2dTransform", false, false, true, "{\"x\":0,\"y\":0,\"rotation\":0,\"scaleX\":1,\"scaleY\":1}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"body2d", "body2d", FieldKind::Struct, "NativeGame2dEntityBody2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"collider2d", "collider2d", FieldKind::Struct, "NativeGame2dEntityCollider2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"sprite", "sprite", FieldKind::Struct, "NativeGame2dEntitySprite", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"animator", "animator", FieldKind::Struct, "NativeGame2dEntityAnimator", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"tilemap", "tilemap", FieldKind::Struct, "NativeGame2dEntityTilemap", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"camera2d", "camera2d", FieldKind::Struct, "NativeGame2dEntityCamera2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"light2d", "light2d", FieldKind::Struct, "NativeGame2dEntityLight2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"gameplay", "gameplay", FieldKind::Struct, "NativeGameGameplay", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"playerSpawn", "playerSpawn", FieldKind::Struct, "NativeGamePlayerSpawn", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"replication", "replication", FieldKind::Struct, "NativeGameReplication", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"props", "props", FieldKind::Map, "json", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"assetIds", "assetIds", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, 5},
    {"behaviors", "behaviors", FieldKind::Array, "NativeGameBehavior", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, 6},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dVector = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dSceneLightingAmbient = {{
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, 0},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGame2dSceneLightingPointsItem = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"color", "color", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^#[0-9a-fA-F]{6}$", std::span<const std::string_view>{}, 2},
    {"intensity", "intensity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"radius", "radius", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"falloff", "falloff", FieldKind::Double, "double", false, false, false, "", true, 0.5, false, true, 4.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dSceneLighting = {{
    {"required", "required", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"ambient", "ambient", FieldKind::Struct, "NativeGame2dSceneLightingAmbient", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"points", "points", FieldKind::Array, "NativeGame2dSceneLightingPointsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 32, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dSceneBackgroundsItemParallax = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 11> kFields_NativeGame2dSceneBackgroundsItem = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"width", "width", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"height", "height", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"layer", "layer", FieldKind::Int, "int64_t", false, false, true, "-100", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"origin", "origin", FieldKind::Struct, "NativeGame2dEntityBody2dVelocity", false, false, true, "{\"x\":0,\"y\":0}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
    {"parallax", "parallax", FieldKind::Struct, "NativeGame2dSceneBackgroundsItemParallax", false, false, true, "{\"x\":1,\"y\":1}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 6},
    {"scrollRate", "scrollRate", FieldKind::Struct, "NativeGame2dEntityBody2dVelocity", false, false, true, "{\"x\":0,\"y\":0}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 7},
    {"mode", "mode", FieldKind::Enum, "NativeGame2dSceneBackgroundsItemMode", false, false, true, "\"repeat\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGame2dSceneBackgroundsItemMode, 8},
    {"frame", "frame", FieldKind::Struct, "NativeGame2dEntitySpriteFrame", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"sampling", "sampling", FieldKind::Enum, "NativeGame2dSceneBackgroundsItemSampling", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGame2dSceneBackgroundsItemSampling, -1},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGame2dScene = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Scene\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 1},
    {"entities", "entities", FieldKind::Array, "NativeGame2dEntity", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 20000, -1, "", std::span<const std::string_view>{}, 2},
    {"gravity", "gravity", FieldKind::Struct, "NativeGame2dVector", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"lighting", "lighting", FieldKind::Struct, "NativeGame2dSceneLighting", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"backgrounds", "backgrounds", FieldKind::Array, "NativeGame2dSceneBackgroundsItem", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dPrefab = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Prefab\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 1},
    {"entities", "entities", FieldKind::Array, "NativeGame2dEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 10000, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dAssetPivot = {{
    {"x", "x", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGame2dAssetTrim = {{
    {"sourceWidth", "sourceWidth", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"sourceHeight", "sourceHeight", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"x", "x", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"y", "y", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 10> kFields_NativeGame2dAsset = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"kind", "kind", FieldKind::Enum, "NativeGameAssetKind", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameAssetKind, 1},
    {"digest", "digest", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-f0-9]{64}$", std::span<const std::string_view>{}, 2},
    {"path", "path", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 4096, -1, "", std::span<const std::string_view>{}, 3},
    {"size", "size", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 2147483647.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"dependencies", "dependencies", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 1024, -1, "", std::span<const std::string_view>{}, 5},
    {"importSettings", "importSettings", FieldKind::Struct, "NativeGameAssetImportSettings", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"sampling", "sampling", FieldKind::Enum, "NativeGame2dAssetSampling", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGame2dAssetSampling, -1},
    {"pivot", "pivot", FieldKind::Struct, "NativeGame2dAssetPivot", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"trim", "trim", FieldKind::Struct, "NativeGame2dAssetTrim", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 20> kFields_NativeGame2dDocument = {{
    {"schemaVersion", "schemaVersion", FieldKind::Int, "int64_t", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"engine", "engine", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"dimension", "dimension", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 3},
    {"title", "title", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 256, -1, "", std::span<const std::string_view>{}, 4},
    {"revision", "revision", FieldKind::Int, "int64_t", false, false, true, "0", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
    {"initialSceneId", "initialSceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 6},
    {"scenes", "scenes", FieldKind::Array, "NativeGame2dScene", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 1024, -1, "", std::span<const std::string_view>{}, 7},
    {"prefabs", "prefabs", FieldKind::Array, "NativeGame2dPrefab", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}, 8},
    {"scripts", "scripts", FieldKind::Array, "NativeGameScript", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}, 9},
    {"assets", "assets", FieldKind::Array, "NativeGame2dAsset", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 100000, -1, "", std::span<const std::string_view>{}, 10},
    {"inputActions", "inputActions", FieldKind::Array, "NativeGameInputAction", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 11},
    {"hud", "hud", FieldKind::Array, "NativeGameHudWidget", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 12},
    {"multiplayer", "multiplayer", FieldKind::Struct, "NativeGameMultiplayerConfig", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"touchControls", "touchControls", FieldKind::Struct, "NativeGameTouchControls", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"gravity", "gravity", FieldKind::Struct, "NativeGame2dVector", false, false, true, "{\"x\":0,\"y\":-9.81}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 13},
    {"healthEntityId", "healthEntityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"camera2d", "camera2d", FieldKind::Struct, "NativeGame2dEntityCamera2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"lighting", "lighting", FieldKind::Struct, "NativeGame2dSceneLighting", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"backgrounds", "backgrounds", FieldKind::Array, "NativeGame2dSceneBackgroundsItem", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, 14},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameScriptCommandSpawn = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entity", "entity", FieldKind::Struct, "NativeGameEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameScriptCommandDespawn = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameScriptCommandSetPosition = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"position", "position", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameScriptCommandSetVelocity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"velocity", "velocity", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameScriptCommandApplyImpulse = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"impulse", "impulse", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameScriptCommandMove = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"direction", "direction", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 1},
    {"jump", "jump", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameScriptCommandEmit = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"name", "name", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"data", "data", FieldKind::JsonValue, "json", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameScriptCommandQuery = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"queryId", "queryId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"origin", "origin", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 2},
    {"direction", "direction", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 3},
    {"maxDistance", "maxDistance", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameScriptCommandScore = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"amount", "amount", FieldKind::Double, "double", false, false, false, "", true, -1000000.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameScriptCommandHealth = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"amount", "amount", FieldKind::Double, "double", false, false, false, "", true, -1000000.0, false, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameScriptCommandTransition = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 9> kFields_NativeGameScriptCommandAudio = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"id", "id", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"volume", "volume", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"bus", "bus", FieldKind::String, "string", false, false, true, "\"sfx\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 4},
    {"music", "music", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
    {"position", "position", FieldKind::Tuple, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameScriptCommandStopAudio = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"voiceId", "voiceId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameScriptCommandParticles = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"count", "count", FieldKind::Int, "int64_t", false, false, false, "", true, 1.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"position", "position", FieldKind::Tuple, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeSaveCommand = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"scope", "scope", FieldKind::Enum, "NativeSaveScope", false, false, true, "\"progress\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeSaveScope, 1},
    {"slot", "slot", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[A-Za-z0-9_-]{1,32}$", std::span<const std::string_view>{}, 2},
    {"data", "data", FieldKind::Map, "json", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeLoadCommand = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"scope", "scope", FieldKind::Enum, "NativeSaveScope", false, false, true, "\"progress\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeSaveScope, 1},
    {"slot", "slot", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[A-Za-z0-9_-]{1,32}$", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameScriptCommandUi = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, 1},
    {"text", "text", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, -1},
    {"value", "value", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"max", "max", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, true, 1000000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"visible", "visible", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameScriptCommandEmitParticles = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"emitter", "emitter", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, -1},
    {"count", "count", FieldKind::Int, "int64_t", true, false, false, "", true, 1.0, false, true, 1024.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameScriptCommandSetVisual = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"rotation", "rotation", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 4, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dScriptCommandSpawn = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entity", "entity", FieldKind::Struct, "NativeGame2dEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dScriptCommandPlayAnimation = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"clip", "clip", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeGame2dVisualOverride = {{
    {"frame", "frame", FieldKind::Struct, "NativeGame2dEntitySpriteFrame", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"tint", "tint", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"opacity", "opacity", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"flipX", "flipX", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"rotation", "rotation", FieldKind::Double, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"scaleX", "scaleX", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"scaleY", "scaleY", FieldKind::Double, "double", true, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dScriptCommandSetVisual = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"visual", "visual", FieldKind::Struct, "NativeGame2dVisualOverride", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dScriptCommandSetPosition = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"position", "position", FieldKind::Struct, "NativeGame2dVector", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dScriptCommandSetVelocity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"velocity", "velocity", FieldKind::Struct, "NativeGame2dVector", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dScriptCommandMove = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"direction", "direction", FieldKind::Struct, "NativeGame2dVector", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGame2dScriptCommandQuery = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"queryId", "queryId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"origin", "origin", FieldKind::Struct, "NativeGame2dVector", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"direction", "direction", FieldKind::Struct, "NativeGame2dVector", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"maxDistance", "maxDistance", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 1000000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
}};
inline constexpr std::array<FieldMeta, 9> kFields_NativeGame2dScriptCommandAudio = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"id", "id", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"volume", "volume", FieldKind::Double, "double", false, false, true, "1", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"bus", "bus", FieldKind::String, "string", false, false, true, "\"sfx\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 4},
    {"music", "music", FieldKind::Bool, "bool", false, false, true, "false", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
    {"position", "position", FieldKind::Struct, "NativeGame2dVector", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGame2dScriptCommandParticles = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"count", "count", FieldKind::Int, "int64_t", false, false, false, "", true, 1.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"position", "position", FieldKind::Struct, "NativeGame2dVector", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationAddScene = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"scene", "scene", FieldKind::Struct, "NativeGameScene", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationRemoveScene = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameOperationAddEntity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"entity", "entity", FieldKind::Struct, "NativeGameEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameOperationUpdateEntity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"entity", "entity", FieldKind::Struct, "NativeGameEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameOperationRemoveEntity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameOperationCloneEntity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 2},
    {"newId", "newId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationAddPrefab = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"prefab", "prefab", FieldKind::Struct, "NativeGamePrefab", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationRemovePrefab = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"prefabId", "prefabId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationSetScript = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"script", "script", FieldKind::Struct, "NativeGameScript", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationRemoveScript = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"scriptId", "scriptId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationSetAsset = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"asset", "asset", FieldKind::Struct, "NativeGameAsset", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationRemoveAsset = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationSetInputActions = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"inputActions", "inputActions", FieldKind::Array, "NativeGameInputAction", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationSetTitle = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"title", "title", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 256, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameOperationReplaceDocument = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"document", "document", FieldKind::Struct, "NativeGame3dDocument", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGameTransaction = {{
    {"requestId", "requestId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"expectedRevision", "expectedRevision", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"operations", "operations", FieldKind::Array, "NativeGameOperation", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 1024, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dOperationSetAsset = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"asset", "asset", FieldKind::Struct, "NativeGame2dAsset", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dOperationAddScene = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"scene", "scene", FieldKind::Struct, "NativeGame2dScene", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dOperationAddEntity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"entity", "entity", FieldKind::Struct, "NativeGame2dEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dOperationUpdateEntity = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"entity", "entity", FieldKind::Struct, "NativeGame2dEntity", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dOperationAddPrefab = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"prefab", "prefab", FieldKind::Struct, "NativeGame2dPrefab", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGame2dOperationReplaceDocument = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"document", "document", FieldKind::Struct, "NativeGame2dDocument", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 3> kFields_NativeGame2dTransaction = {{
    {"requestId", "requestId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"expectedRevision", "expectedRevision", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"operations", "operations", FieldKind::Array, "NativeGame2dOperation", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 1024, -1, "", std::span<const std::string_view>{}, 2},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeGameEventOption0 = {{
    {"a", "a", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"b", "b", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"sensor", "sensor", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"phase", "phase", FieldKind::Enum, "NativeGameEventOption0Phase", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameEventOption0Phase, 3},
    {"normalX", "normalX", FieldKind::Double, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"normalY", "normalY", FieldKind::Double, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameEventOption1 = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"name", "name", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"data", "data", FieldKind::JsonValue, "json", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameEventOption2 = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 2> kFields_NativeGameEventOption3 = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
}};
inline constexpr std::array<FieldMeta, 8> kFields_NativePresentationEventOption0 = {{
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 2},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"presentationType", "presentationType", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"emitter", "emitter", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, -1},
    {"count", "count", FieldKind::Int, "int64_t", true, false, false, "", true, 1.0, false, true, 1024.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 13> kFields_NativePresentationEventOption1 = {{
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 2},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"presentationType", "presentationType", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 5},
    {"volume", "volume", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 6},
    {"loop", "loop", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 7},
    {"bus", "bus", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 8},
    {"music", "music", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 9},
    {"position", "position", FieldKind::Variant, "NativePresentationEventOption1Position", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"startTick", "startTick", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativePresentationEventOption2 = {{
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 2},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"presentationType", "presentationType", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"voiceId", "voiceId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 5},
}};
inline constexpr std::array<FieldMeta, 8> kFields_NativePresentationEventOption3 = {{
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 2},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"presentationType", "presentationType", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"count", "count", FieldKind::Int, "int64_t", false, false, false, "", true, 1.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
    {"position", "position", FieldKind::Variant, "NativePresentationEventOption1Position", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeSaveRequestSave = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"scope", "scope", FieldKind::Enum, "NativeSaveScope", false, false, true, "\"progress\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeSaveScope, 1},
    {"slot", "slot", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[A-Za-z0-9_-]{1,32}$", std::span<const std::string_view>{}, 2},
    {"data", "data", FieldKind::Map, "json", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
    {"sequence", "sequence", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 3.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 6},
}};
inline constexpr std::array<FieldMeta, 6> kFields_NativeSaveRequestLoad = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"scope", "scope", FieldKind::Enum, "NativeSaveScope", false, false, true, "\"progress\"", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeSaveScope, 1},
    {"slot", "slot", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[A-Za-z0-9_-]{1,32}$", std::span<const std::string_view>{}, 2},
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"sequence", "sequence", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 3.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
}};
inline constexpr std::array<FieldMeta, 7> kFields_NativeFrame2DQueryResultsItem = {{
    {"queryId", "queryId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"ownerId", "ownerId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"hit", "hit", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"entityId", "entityId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"fraction", "fraction", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"position", "position", FieldKind::Variant, "NativePresentationEventOption1Position", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"normal", "normal", FieldKind::Tuple, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeFrame2DLogsItem = {{
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"behaviorId", "behaviorId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"message", "message", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 65536, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeFrameEntity2DTouching = {{
    {"up", "up", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"down", "down", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"left", "left", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"right", "right", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 27> kFields_NativeFrameEntity2D = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Entity\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 1},
    {"parentId", "parentId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"prefabId", "prefabId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"prefabOverrides", "prefabOverrides", FieldKind::Array, "NativeGame2dPrefabOverride", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}, 2},
    {"transform", "transform", FieldKind::Struct, "NativeGame2dTransform", false, false, true, "{\"x\":0,\"y\":0,\"rotation\":0,\"scaleX\":1,\"scaleY\":1}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"body2d", "body2d", FieldKind::Struct, "NativeGame2dEntityBody2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"collider2d", "collider2d", FieldKind::Struct, "NativeGame2dEntityCollider2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"sprite", "sprite", FieldKind::Struct, "NativeGame2dEntitySprite", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"animator", "animator", FieldKind::Struct, "NativeGame2dEntityAnimator", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"tilemap", "tilemap", FieldKind::Struct, "NativeGame2dEntityTilemap", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"camera2d", "camera2d", FieldKind::Struct, "NativeGame2dEntityCamera2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"light2d", "light2d", FieldKind::Struct, "NativeGame2dEntityLight2d", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"gameplay", "gameplay", FieldKind::Struct, "NativeGameGameplay", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"playerSpawn", "playerSpawn", FieldKind::Struct, "NativeGamePlayerSpawn", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"replication", "replication", FieldKind::Struct, "NativeGameReplication", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"props", "props", FieldKind::Map, "json", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"assetIds", "assetIds", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, 5},
    {"behaviors", "behaviors", FieldKind::Array, "NativeGameBehavior", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, 6},
    {"grounded", "grounded", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"runtimeAge", "runtimeAge", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"spawnTick", "spawnTick", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"velocity", "velocity", FieldKind::Struct, "NativeGame2dVector", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"touching", "touching", FieldKind::Struct, "NativeFrameEntity2DTouching", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"animation", "animation", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"animationTick", "animationTick", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"visualOverride", "visualOverride", FieldKind::Struct, "NativeGame2dVisualOverride", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeFrame2DCamera = {{
    {"zoom", "zoom", FieldKind::Double, "double", false, false, true, "1", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"width", "width", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"height", "height", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"x", "x", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"y", "y", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
}};
inline constexpr std::span<const FieldMeta> kFields_NativeFrame2DLightingOption1{};
inline constexpr std::array<FieldMeta, 19> kFields_NativeFrame2D = {{
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 2},
    {"events", "events", FieldKind::Array, "NativeGameEvent", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 4096, -1, "", std::span<const std::string_view>{}, 3},
    {"presentationEvents", "presentationEvents", FieldKind::Array, "NativePresentationEvent", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 8192, -1, "", std::span<const std::string_view>{}, 4},
    {"hostRequests", "hostRequests", FieldKind::Array, "NativeSaveRequest", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 4, -1, "", std::span<const std::string_view>{}, 5},
    {"queryResults", "queryResults", FieldKind::Array, "NativeFrame2DQueryResultsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 8192, -1, "", std::span<const std::string_view>{}, 6},
    {"music", "music", FieldKind::Array, "NativePresentationEvent", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, 7},
    {"score", "score", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 8},
    {"health", "health", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 9},
    {"logs", "logs", FieldKind::Array, "NativeFrame2DLogsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 10},
    {"hud", "hud", FieldKind::Array, "NativeGameHudWidget", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 11},
    {"dimension", "dimension", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 12},
    {"authoredOrder", "authoredOrder", FieldKind::Map, "int64_t", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 13},
    {"worldTransforms", "worldTransforms", FieldKind::Map, "NativeGame2dTransform", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 14},
    {"entities", "entities", FieldKind::Array, "NativeFrameEntity2D", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 20000, -1, "", std::span<const std::string_view>{}, 15},
    {"camera", "camera", FieldKind::Struct, "NativeFrame2DCamera", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 16},
    {"lighting", "lighting", FieldKind::Variant, "NativeFrame2DLighting", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 17},
    {"backgrounds", "backgrounds", FieldKind::Array, "NativeGame2dSceneBackgroundsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, 18},
}};
inline constexpr std::array<FieldMeta, 4> kFields_NativeGameUiFrameInsets = {{
    {"top", "top", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"right", "right", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"bottom", "bottom", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 2},
    {"left", "left", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 4096.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
}};
inline constexpr std::array<FieldMeta, 5> kFields_NativeGameUiFrame = {{
    {"safeArea", "safeArea", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"focusNavigation", "focusNavigation", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"nodes", "nodes", FieldKind::Array, "NativeGameUiTreeNodesItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 2},
    {"focusId", "focusId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, -1},
    {"insets", "insets", FieldKind::Struct, "NativeGameUiFrameInsets", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 15> kFields_NativeGameParticleSample = {{
    {"entityId", "entityId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 128, -1, "", std::span<const std::string_view>{}, 0},
    {"emitterId", "emitterId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, 1, 64, -1, "", std::span<const std::string_view>{}, 1},
    {"position", "position", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 2},
    {"velocity", "velocity", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 3},
    {"color", "color", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, 4},
    {"opacity", "opacity", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 5},
    {"life", "life", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 1.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 6},
    {"size", "size", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 100000.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 7},
    {"rotation", "rotation", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 8},
    {"age", "age", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 60.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 9},
    {"lifetime", "lifetime", FieldKind::Double, "double", false, false, false, "", true, 0.0, true, true, 60.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 10},
    {"render", "render", FieldKind::Variant, "NativeGameParticleRender", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 11},
    {"blend", "blend", FieldKind::Enum, "NativeGameParticleSampleBlend", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", kEnum_NativeGameParticleSampleBlend, 12},
    {"unlit", "unlit", FieldKind::Bool, "bool", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 13},
    {"softness", "softness", FieldKind::Double, "double", false, false, false, "", true, 0.0, false, true, 100.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 14},
}};
inline constexpr std::array<FieldMeta, 8> kFields_NativeFrameEntity3DVisualModel = {{
    {"kind", "kind", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"assetId", "assetId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 1},
    {"cameraRelative", "cameraRelative", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"castShadow", "castShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"receiveShadow", "receiveShadow", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"animation", "animation", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9999.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"animationTime", "animationTime", FieldKind::Double, "double", true, false, false, "", true, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"animationLoop", "animationLoop", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::array<FieldMeta, 1> kFields_NativeGame3dVisualOverride = {{
    {"rotation", "rotation", FieldKind::Tuple, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 4, "", std::span<const std::string_view>{}, 0},
}};
inline constexpr std::array<FieldMeta, 26> kFields_NativeFrameEntity3D = {{
    {"id", "id", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 0},
    {"name", "name", FieldKind::String, "string", false, false, true, "\"Entity\"", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 1},
    {"parentId", "parentId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"prefabId", "prefabId", FieldKind::String, "string", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, -1},
    {"prefabOverrides", "prefabOverrides", FieldKind::Array, "NativeGamePrefabOverride", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 10000, -1, "", std::span<const std::string_view>{}, 2},
    {"body", "body", FieldKind::Struct, "NativeGameBody", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"collider", "collider", FieldKind::Variant, "NativeGameCollider", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"character", "character", FieldKind::Struct, "NativeGameCharacter", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"gameplay", "gameplay", FieldKind::Struct, "NativeGameGameplay", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"visual", "visual", FieldKind::Variant, "NativeFrameEntity3DVisual", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"camera3d", "camera3d", FieldKind::Struct, "NativeGameCamera3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"animator3d", "animator3d", FieldKind::Struct, "NativeGameAnimator3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"light3d", "light3d", FieldKind::Variant, "NativeGameLight3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"decal3d", "decal3d", FieldKind::Struct, "NativeGameDecal3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"particles", "particles", FieldKind::Struct, "NativeGameParticles", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"transform", "transform", FieldKind::Struct, "NativeGameTransform", false, false, true, "{\"position\":[0,0,0],\"rotation\":[0,0,0,1],\"scale\":[1,1,1]}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 3},
    {"playerSpawn", "playerSpawn", FieldKind::Struct, "NativeGamePlayerSpawn", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"replication", "replication", FieldKind::Struct, "NativeGameReplication", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"props", "props", FieldKind::Map, "json", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 4},
    {"assetIds", "assetIds", FieldKind::Array, "string", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, 5},
    {"behaviors", "behaviors", FieldKind::Array, "NativeGameBehavior", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, 6},
    {"grounded", "grounded", FieldKind::Bool, "bool", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"runtimeAge", "runtimeAge", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"spawnTick", "spawnTick", FieldKind::Int, "int64_t", true, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"velocity", "velocity", FieldKind::Tuple, "double", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, 3, "", std::span<const std::string_view>{}, -1},
    {"visualOverride", "visualOverride", FieldKind::Struct, "NativeGame3dVisualOverride", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
}};
inline constexpr std::span<const FieldMeta> kFields_NativeFrame3DCameraOption1{};
inline constexpr std::span<const FieldMeta> kFields_NativeFrame3DLighting{};
inline constexpr std::array<FieldMeta, 23> kFields_NativeFrame3D = {{
    {"tick", "tick", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 0},
    {"generation", "generation", FieldKind::Int, "int64_t", false, false, false, "", true, 0.0, false, true, 9007199254740991.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 1},
    {"sceneId", "sceneId", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$", std::span<const std::string_view>{}, 2},
    {"events", "events", FieldKind::Array, "NativeGameEvent", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 4096, -1, "", std::span<const std::string_view>{}, 3},
    {"presentationEvents", "presentationEvents", FieldKind::Array, "NativePresentationEvent", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 8192, -1, "", std::span<const std::string_view>{}, 4},
    {"hostRequests", "hostRequests", FieldKind::Array, "NativeSaveRequest", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 4, -1, "", std::span<const std::string_view>{}, 5},
    {"queryResults", "queryResults", FieldKind::Array, "NativeFrame2DQueryResultsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 8192, -1, "", std::span<const std::string_view>{}, 6},
    {"music", "music", FieldKind::Array, "NativePresentationEvent", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 128, -1, "", std::span<const std::string_view>{}, 7},
    {"score", "score", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 8},
    {"health", "health", FieldKind::Double, "double", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 9},
    {"logs", "logs", FieldKind::Array, "NativeFrame2DLogsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 10},
    {"hud", "hud", FieldKind::Array, "NativeGameHudWidget", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 256, -1, "", std::span<const std::string_view>{}, 11},
    {"dimension", "dimension", FieldKind::String, "string", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 12},
    {"environment", "environment", FieldKind::Struct, "NativeGameEnvironment3D", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"presentation", "presentation", FieldKind::Struct, "NativeGamePresentation", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"ui", "ui", FieldKind::Struct, "NativeGameUiFrame", true, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, -1},
    {"particles", "particles", FieldKind::Array, "NativeGameParticleSample", false, false, true, "[]", false, 0.0, false, false, 0.0, false, -1, 8192, -1, "", std::span<const std::string_view>{}, 13},
    {"authoredOrder", "authoredOrder", FieldKind::Map, "int64_t", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 14},
    {"worldTransforms", "worldTransforms", FieldKind::Map, "NativeGameTransform", false, false, true, "{}", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 15},
    {"entities", "entities", FieldKind::Array, "NativeFrameEntity3D", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 20000, -1, "", std::span<const std::string_view>{}, 16},
    {"camera", "camera", FieldKind::Variant, "NativeFrame3DCamera", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 17},
    {"lighting", "lighting", FieldKind::Struct, "NativeFrame3DLighting", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, -1, -1, "", std::span<const std::string_view>{}, 18},
    {"backgrounds", "backgrounds", FieldKind::Array, "NativeGame2dSceneBackgroundsItem", false, false, false, "", false, 0.0, false, false, 0.0, false, -1, 0, -1, "", std::span<const std::string_view>{}, 19},
}};

inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameEnvironment3DSky_0 = {std::string_view("color")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameEnvironment3DSky_1 = {std::string_view("procedural")};
inline constexpr std::array<VariantOptionMeta, 2> kVariantOptions_NativeGameEnvironment3DSky = {{
    {"NativeGameEnvironment3DSkyColor", kVariantDisc_NativeGameEnvironment3DSky_0},
    {"NativeGameEnvironment3DSkyProcedural", kVariantDisc_NativeGameEnvironment3DSky_1},
}};
inline constexpr std::array<std::string_view, 3> kVariantDisc_NativeGameCollider_0 = {std::string_view("box"), std::string_view("sphere"), std::string_view("capsule")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameCollider_1 = {std::string_view("mesh")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameCollider_2 = {std::string_view("compound")};
inline constexpr std::array<VariantOptionMeta, 3> kVariantOptions_NativeGameCollider = {{
    {"NativeGameColliderOption0", kVariantDisc_NativeGameCollider_0},
    {"NativeGameColliderOption1", kVariantDisc_NativeGameCollider_1},
    {"NativeGameColliderOption2", kVariantDisc_NativeGameCollider_2},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameVisual_0 = {std::string_view("primitive")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameVisual_1 = {std::string_view("model")};
inline constexpr std::array<VariantOptionMeta, 2> kVariantOptions_NativeGameVisual = {{
    {"NativeGameVisualPrimitive", kVariantDisc_NativeGameVisual_0},
    {"NativeGameVisualModel", kVariantDisc_NativeGameVisual_1},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameLight3D_0 = {std::string_view("directional")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameLight3D_1 = {std::string_view("point")};
inline constexpr std::array<VariantOptionMeta, 2> kVariantOptions_NativeGameLight3D = {{
    {"NativeGameLight3DDirectional", kVariantDisc_NativeGameLight3D_0},
    {"NativeGameLight3DPoint", kVariantDisc_NativeGameLight3D_1},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameParticleEmitterShape_0 = {std::string_view("point")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameParticleEmitterShape_1 = {std::string_view("sphere")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameParticleEmitterShape_2 = {std::string_view("cone")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameParticleEmitterShape_3 = {std::string_view("box")};
inline constexpr std::array<VariantOptionMeta, 4> kVariantOptions_NativeGameParticleEmitterShape = {{
    {"NativeGameParticleEmitterShapePoint", kVariantDisc_NativeGameParticleEmitterShape_0},
    {"NativeGameParticleEmitterShapeSphere", kVariantDisc_NativeGameParticleEmitterShape_1},
    {"NativeGameParticleEmitterShapeCone", kVariantDisc_NativeGameParticleEmitterShape_2},
    {"NativeGameParticleEmitterShapeBox", kVariantDisc_NativeGameParticleEmitterShape_3},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameParticleRender_0 = {std::string_view("billboard")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameParticleRender_1 = {std::string_view("stretched")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameParticleRender_2 = {std::string_view("mesh")};
inline constexpr std::array<VariantOptionMeta, 3> kVariantOptions_NativeGameParticleRender = {{
    {"NativeGameParticleRenderBillboard", kVariantDisc_NativeGameParticleRender_0},
    {"NativeGameParticleRenderStretched", kVariantDisc_NativeGameParticleRender_1},
    {"NativeGameParticleRenderMesh", kVariantDisc_NativeGameParticleRender_2},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameCamera_1 = {std::string_view("firstPerson")};
inline constexpr std::array<VariantOptionMeta, 2> kVariantOptions_NativeGameCamera = {{
    {"NativeGameFixedCamera", std::span<const std::string_view>{}},
    {"NativeGameFirstPersonCamera", kVariantDisc_NativeGameCamera_1},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameUiTreeNodesItem_0 = {std::string_view("panel")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameUiTreeNodesItem_1 = {std::string_view("text")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameUiTreeNodesItem_2 = {std::string_view("bar")};
inline constexpr std::array<VariantOptionMeta, 3> kVariantOptions_NativeGameUiTreeNodesItem = {{
    {"NativeGameUiTreeNodesItemPanel", kVariantDisc_NativeGameUiTreeNodesItem_0},
    {"NativeGameUiTreeNodesItemText", kVariantDisc_NativeGameUiTreeNodesItem_1},
    {"NativeGameUiTreeNodesItemBar", kVariantDisc_NativeGameUiTreeNodesItem_2},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameHudWidget_0 = {std::string_view("text")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameHudWidget_1 = {std::string_view("button")};
inline constexpr std::array<VariantOptionMeta, 2> kVariantOptions_NativeGameHudWidget = {{
    {"NativeGameHudWidgetText", kVariantDisc_NativeGameHudWidget_0},
    {"NativeGameHudWidgetButton", kVariantDisc_NativeGameHudWidget_1},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameDocument_0 = {std::string_view("3d")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameDocument_1 = {std::string_view("2d")};
inline constexpr std::array<VariantOptionMeta, 2> kVariantOptions_NativeGameDocument = {{
    {"NativeGame3dDocument", kVariantDisc_NativeGameDocument_0},
    {"NativeGame2dDocument", kVariantDisc_NativeGameDocument_1},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_0 = {std::string_view("spawn")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_1 = {std::string_view("despawn")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_2 = {std::string_view("setPosition")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_3 = {std::string_view("setVelocity")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_4 = {std::string_view("applyImpulse")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_5 = {std::string_view("move")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_6 = {std::string_view("emit")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_7 = {std::string_view("query")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_8 = {std::string_view("score")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_9 = {std::string_view("health")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_10 = {std::string_view("transition")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_11 = {std::string_view("audio")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_12 = {std::string_view("stopAudio")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_13 = {std::string_view("particles")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_14 = {std::string_view("save")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_15 = {std::string_view("load")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_16 = {std::string_view("ui")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_17 = {std::string_view("emitParticles")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameScriptCommand_18 = {std::string_view("setVisual")};
inline constexpr std::array<VariantOptionMeta, 19> kVariantOptions_NativeGameScriptCommand = {{
    {"NativeGameScriptCommandSpawn", kVariantDisc_NativeGameScriptCommand_0},
    {"NativeGameScriptCommandDespawn", kVariantDisc_NativeGameScriptCommand_1},
    {"NativeGameScriptCommandSetPosition", kVariantDisc_NativeGameScriptCommand_2},
    {"NativeGameScriptCommandSetVelocity", kVariantDisc_NativeGameScriptCommand_3},
    {"NativeGameScriptCommandApplyImpulse", kVariantDisc_NativeGameScriptCommand_4},
    {"NativeGameScriptCommandMove", kVariantDisc_NativeGameScriptCommand_5},
    {"NativeGameScriptCommandEmit", kVariantDisc_NativeGameScriptCommand_6},
    {"NativeGameScriptCommandQuery", kVariantDisc_NativeGameScriptCommand_7},
    {"NativeGameScriptCommandScore", kVariantDisc_NativeGameScriptCommand_8},
    {"NativeGameScriptCommandHealth", kVariantDisc_NativeGameScriptCommand_9},
    {"NativeGameScriptCommandTransition", kVariantDisc_NativeGameScriptCommand_10},
    {"NativeGameScriptCommandAudio", kVariantDisc_NativeGameScriptCommand_11},
    {"NativeGameScriptCommandStopAudio", kVariantDisc_NativeGameScriptCommand_12},
    {"NativeGameScriptCommandParticles", kVariantDisc_NativeGameScriptCommand_13},
    {"NativeSaveCommand", kVariantDisc_NativeGameScriptCommand_14},
    {"NativeLoadCommand", kVariantDisc_NativeGameScriptCommand_15},
    {"NativeGameScriptCommandUi", kVariantDisc_NativeGameScriptCommand_16},
    {"NativeGameScriptCommandEmitParticles", kVariantDisc_NativeGameScriptCommand_17},
    {"NativeGameScriptCommandSetVisual", kVariantDisc_NativeGameScriptCommand_18},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_0 = {std::string_view("despawn")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_1 = {std::string_view("emit")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_2 = {std::string_view("score")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_3 = {std::string_view("health")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_4 = {std::string_view("transition")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_5 = {std::string_view("stopAudio")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_6 = {std::string_view("spawn")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_7 = {std::string_view("playAnimation")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_8 = {std::string_view("setVisual")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_9 = {std::string_view("setPosition")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_10 = {std::string_view("setVelocity")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_11 = {std::string_view("move")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_12 = {std::string_view("query")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_13 = {std::string_view("audio")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_14 = {std::string_view("particles")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_15 = {std::string_view("save")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dScriptCommand_16 = {std::string_view("load")};
inline constexpr std::array<VariantOptionMeta, 17> kVariantOptions_NativeGame2dScriptCommand = {{
    {"NativeGameScriptCommandDespawn", kVariantDisc_NativeGame2dScriptCommand_0},
    {"NativeGameScriptCommandEmit", kVariantDisc_NativeGame2dScriptCommand_1},
    {"NativeGameScriptCommandScore", kVariantDisc_NativeGame2dScriptCommand_2},
    {"NativeGameScriptCommandHealth", kVariantDisc_NativeGame2dScriptCommand_3},
    {"NativeGameScriptCommandTransition", kVariantDisc_NativeGame2dScriptCommand_4},
    {"NativeGameScriptCommandStopAudio", kVariantDisc_NativeGame2dScriptCommand_5},
    {"NativeGame2dScriptCommandSpawn", kVariantDisc_NativeGame2dScriptCommand_6},
    {"NativeGame2dScriptCommandPlayAnimation", kVariantDisc_NativeGame2dScriptCommand_7},
    {"NativeGame2dScriptCommandSetVisual", kVariantDisc_NativeGame2dScriptCommand_8},
    {"NativeGame2dScriptCommandSetPosition", kVariantDisc_NativeGame2dScriptCommand_9},
    {"NativeGame2dScriptCommandSetVelocity", kVariantDisc_NativeGame2dScriptCommand_10},
    {"NativeGame2dScriptCommandMove", kVariantDisc_NativeGame2dScriptCommand_11},
    {"NativeGame2dScriptCommandQuery", kVariantDisc_NativeGame2dScriptCommand_12},
    {"NativeGame2dScriptCommandAudio", kVariantDisc_NativeGame2dScriptCommand_13},
    {"NativeGame2dScriptCommandParticles", kVariantDisc_NativeGame2dScriptCommand_14},
    {"NativeSaveCommand", kVariantDisc_NativeGame2dScriptCommand_15},
    {"NativeLoadCommand", kVariantDisc_NativeGame2dScriptCommand_16},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_0 = {std::string_view("addScene")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_1 = {std::string_view("removeScene")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_2 = {std::string_view("addEntity")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_3 = {std::string_view("updateEntity")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_4 = {std::string_view("removeEntity")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_5 = {std::string_view("cloneEntity")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_6 = {std::string_view("addPrefab")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_7 = {std::string_view("removePrefab")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_8 = {std::string_view("setScript")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_9 = {std::string_view("removeScript")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_10 = {std::string_view("setAsset")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_11 = {std::string_view("removeAsset")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_12 = {std::string_view("setInputActions")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_13 = {std::string_view("setTitle")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameOperation_14 = {std::string_view("replaceDocument")};
inline constexpr std::array<VariantOptionMeta, 15> kVariantOptions_NativeGameOperation = {{
    {"NativeGameOperationAddScene", kVariantDisc_NativeGameOperation_0},
    {"NativeGameOperationRemoveScene", kVariantDisc_NativeGameOperation_1},
    {"NativeGameOperationAddEntity", kVariantDisc_NativeGameOperation_2},
    {"NativeGameOperationUpdateEntity", kVariantDisc_NativeGameOperation_3},
    {"NativeGameOperationRemoveEntity", kVariantDisc_NativeGameOperation_4},
    {"NativeGameOperationCloneEntity", kVariantDisc_NativeGameOperation_5},
    {"NativeGameOperationAddPrefab", kVariantDisc_NativeGameOperation_6},
    {"NativeGameOperationRemovePrefab", kVariantDisc_NativeGameOperation_7},
    {"NativeGameOperationSetScript", kVariantDisc_NativeGameOperation_8},
    {"NativeGameOperationRemoveScript", kVariantDisc_NativeGameOperation_9},
    {"NativeGameOperationSetAsset", kVariantDisc_NativeGameOperation_10},
    {"NativeGameOperationRemoveAsset", kVariantDisc_NativeGameOperation_11},
    {"NativeGameOperationSetInputActions", kVariantDisc_NativeGameOperation_12},
    {"NativeGameOperationSetTitle", kVariantDisc_NativeGameOperation_13},
    {"NativeGameOperationReplaceDocument", kVariantDisc_NativeGameOperation_14},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_0 = {std::string_view("setAsset")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_1 = {std::string_view("removeScene")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_2 = {std::string_view("removeEntity")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_3 = {std::string_view("cloneEntity")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_4 = {std::string_view("removePrefab")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_5 = {std::string_view("setScript")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_6 = {std::string_view("removeScript")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_7 = {std::string_view("removeAsset")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_8 = {std::string_view("setInputActions")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_9 = {std::string_view("setTitle")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_10 = {std::string_view("addScene")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_11 = {std::string_view("addEntity")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_12 = {std::string_view("updateEntity")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_13 = {std::string_view("addPrefab")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGame2dOperation_14 = {std::string_view("replaceDocument")};
inline constexpr std::array<VariantOptionMeta, 15> kVariantOptions_NativeGame2dOperation = {{
    {"NativeGame2dOperationSetAsset", kVariantDisc_NativeGame2dOperation_0},
    {"NativeGameOperationRemoveScene", kVariantDisc_NativeGame2dOperation_1},
    {"NativeGameOperationRemoveEntity", kVariantDisc_NativeGame2dOperation_2},
    {"NativeGameOperationCloneEntity", kVariantDisc_NativeGame2dOperation_3},
    {"NativeGameOperationRemovePrefab", kVariantDisc_NativeGame2dOperation_4},
    {"NativeGameOperationSetScript", kVariantDisc_NativeGame2dOperation_5},
    {"NativeGameOperationRemoveScript", kVariantDisc_NativeGame2dOperation_6},
    {"NativeGameOperationRemoveAsset", kVariantDisc_NativeGame2dOperation_7},
    {"NativeGameOperationSetInputActions", kVariantDisc_NativeGame2dOperation_8},
    {"NativeGameOperationSetTitle", kVariantDisc_NativeGame2dOperation_9},
    {"NativeGame2dOperationAddScene", kVariantDisc_NativeGame2dOperation_10},
    {"NativeGame2dOperationAddEntity", kVariantDisc_NativeGame2dOperation_11},
    {"NativeGame2dOperationUpdateEntity", kVariantDisc_NativeGame2dOperation_12},
    {"NativeGame2dOperationAddPrefab", kVariantDisc_NativeGame2dOperation_13},
    {"NativeGame2dOperationReplaceDocument", kVariantDisc_NativeGame2dOperation_14},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameEvent_1 = {std::string_view("emit")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameEvent_2 = {std::string_view("collected")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeGameEvent_3 = {std::string_view("sceneEnter")};
inline constexpr std::array<VariantOptionMeta, 4> kVariantOptions_NativeGameEvent = {{
    {"NativeGameEventOption0", std::span<const std::string_view>{}},
    {"NativeGameEventOption1", kVariantDisc_NativeGameEvent_1},
    {"NativeGameEventOption2", kVariantDisc_NativeGameEvent_2},
    {"NativeGameEventOption3", kVariantDisc_NativeGameEvent_3},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativePresentationEvent_0 = {std::string_view("particles")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativePresentationEvent_1 = {std::string_view("play")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativePresentationEvent_2 = {std::string_view("stop")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativePresentationEvent_3 = {std::string_view("emit")};
inline constexpr std::array<VariantOptionMeta, 4> kVariantOptions_NativePresentationEvent = {{
    {"NativePresentationEventOption0", kVariantDisc_NativePresentationEvent_0},
    {"NativePresentationEventOption1", kVariantDisc_NativePresentationEvent_1},
    {"NativePresentationEventOption2", kVariantDisc_NativePresentationEvent_2},
    {"NativePresentationEventOption3", kVariantDisc_NativePresentationEvent_3},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeSaveRequest_0 = {std::string_view("save")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeSaveRequest_1 = {std::string_view("load")};
inline constexpr std::array<VariantOptionMeta, 2> kVariantOptions_NativeSaveRequest = {{
    {"NativeSaveRequestSave", kVariantDisc_NativeSaveRequest_0},
    {"NativeSaveRequestLoad", kVariantDisc_NativeSaveRequest_1},
}};
inline constexpr std::array<VariantOptionMeta, 2> kVariantOptions_NativeFrame2DLighting = {{
    {"NativeGame2dSceneLighting", std::span<const std::string_view>{}},
    {"NativeFrame2DLightingOption1", std::span<const std::string_view>{}},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeFrameEntity3DVisual_0 = {std::string_view("primitive")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeFrameEntity3DVisual_1 = {std::string_view("model")};
inline constexpr std::array<VariantOptionMeta, 2> kVariantOptions_NativeFrameEntity3DVisual = {{
    {"NativeGameVisualPrimitive", kVariantDisc_NativeFrameEntity3DVisual_0},
    {"NativeFrameEntity3DVisualModel", kVariantDisc_NativeFrameEntity3DVisual_1},
}};
inline constexpr std::array<VariantOptionMeta, 2> kVariantOptions_NativeFrame3DCamera = {{
    {"NativeGameFixedCamera", std::span<const std::string_view>{}},
    {"NativeFrame3DCameraOption1", std::span<const std::string_view>{}},
}};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeFrame_0 = {std::string_view("2d")};
inline constexpr std::array<std::string_view, 1> kVariantDisc_NativeFrame_1 = {std::string_view("3d")};
inline constexpr std::array<VariantOptionMeta, 2> kVariantOptions_NativeFrame = {{
    {"NativeFrame2D", kVariantDisc_NativeFrame_0},
    {"NativeFrame3D", kVariantDisc_NativeFrame_1},
}};

inline constexpr std::array<EnumMeta, 24> kAllEnums = {{
    {"NativeGameBodyType", kEnum_NativeGameBodyType},
    {"NativeGameColliderOption0Shape", kEnum_NativeGameColliderOption0Shape},
    {"NativeGameColliderSubShapeShape", kEnum_NativeGameColliderSubShapeShape},
    {"NativeGameVisualPrimitiveShape", kEnum_NativeGameVisualPrimitiveShape},
    {"NativeGameMaterial3DAlphaMode", kEnum_NativeGameMaterial3DAlphaMode},
    {"NativeGameParticleEmitterSpace", kEnum_NativeGameParticleEmitterSpace},
    {"NativeGameParticleEmitterBlend", kEnum_NativeGameParticleEmitterBlend},
    {"NativeGameReplicationOwnerMode", kEnum_NativeGameReplicationOwnerMode},
    {"NativeGameReplicationPropertyValueType", kEnum_NativeGameReplicationPropertyValueType},
    {"NativeGameReplicationPropertyAudience", kEnum_NativeGameReplicationPropertyAudience},
    {"NativeGameScriptLanguage", kEnum_NativeGameScriptLanguage},
    {"NativeGameAssetKind", kEnum_NativeGameAssetKind},
    {"NativeGameUiTreeNodesItemTextAlign", kEnum_NativeGameUiTreeNodesItemTextAlign},
    {"NativeGameUiTreeNodesItemBarDirection", kEnum_NativeGameUiTreeNodesItemBarDirection},
    {"NativeGameTouchControlsLayout", kEnum_NativeGameTouchControlsLayout},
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

inline constexpr std::array<StructMeta, 183> kAllStructs = {{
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
    {"NativeGameJoint3D", true, kFields_NativeGameJoint3D},
    {"NativeGameTransform", true, kFields_NativeGameTransform},
    {"NativeGameBehavior", true, kFields_NativeGameBehavior},
    {"NativeGamePrefabOverride", true, kFields_NativeGamePrefabOverride},
    {"NativeGameBody", true, kFields_NativeGameBody},
    {"NativeGameColliderOption0", true, kFields_NativeGameColliderOption0},
    {"NativeGameColliderOption1", true, kFields_NativeGameColliderOption1},
    {"NativeGameColliderSubShape", true, kFields_NativeGameColliderSubShape},
    {"NativeGameColliderOption2", true, kFields_NativeGameColliderOption2},
    {"NativeGameCharacterMotor", true, kFields_NativeGameCharacterMotor},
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
    {"NativeGamePlayerSpawn", true, kFields_NativeGamePlayerSpawn},
    {"NativeGameReplicationProperty", true, kFields_NativeGameReplicationProperty},
    {"NativeGameReplication", true, kFields_NativeGameReplication},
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
    {"NativeGameMultiplayerConfig", true, kFields_NativeGameMultiplayerConfig},
    {"NativeGamePhysicsMaterial", true, kFields_NativeGamePhysicsMaterial},
    {"NativeGameTouchButtonPosition", true, kFields_NativeGameTouchButtonPosition},
    {"NativeGameTouchButton", true, kFields_NativeGameTouchButton},
    {"NativeGameTouchControls", true, kFields_NativeGameTouchControls},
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

inline constexpr std::array<VariantMeta, 21> kAllVariants = {{
    {"NativeGameEnvironment3DSky", "kind", kVariantOptions_NativeGameEnvironment3DSky},
    {"NativeGameCollider", "shape", kVariantOptions_NativeGameCollider},
    {"NativeGameVisual", "kind", kVariantOptions_NativeGameVisual},
    {"NativeGameLight3D", "kind", kVariantOptions_NativeGameLight3D},
    {"NativeGameParticleEmitterShape", "kind", kVariantOptions_NativeGameParticleEmitterShape},
    {"NativeGameParticleRender", "kind", kVariantOptions_NativeGameParticleRender},
    {"NativeGameCamera", "kind", kVariantOptions_NativeGameCamera},
    {"NativeGameUiTreeNodesItem", "kind", kVariantOptions_NativeGameUiTreeNodesItem},
    {"NativeGameHudWidget", "kind", kVariantOptions_NativeGameHudWidget},
    {"NativeGameDocument", "dimension", kVariantOptions_NativeGameDocument},
    {"NativeGameScriptCommand", "kind", kVariantOptions_NativeGameScriptCommand},
    {"NativeGame2dScriptCommand", "kind", kVariantOptions_NativeGame2dScriptCommand},
    {"NativeGameOperation", "kind", kVariantOptions_NativeGameOperation},
    {"NativeGame2dOperation", "kind", kVariantOptions_NativeGame2dOperation},
    {"NativeGameEvent", "kind", kVariantOptions_NativeGameEvent},
    {"NativePresentationEvent", "kind", kVariantOptions_NativePresentationEvent},
    {"NativeSaveRequest", "kind", kVariantOptions_NativeSaveRequest},
    {"NativeFrame2DLighting", "", kVariantOptions_NativeFrame2DLighting},
    {"NativeFrameEntity3DVisual", "kind", kVariantOptions_NativeFrameEntity3DVisual},
    {"NativeFrame3DCamera", "", kVariantOptions_NativeFrame3DCamera},
    {"NativeFrame", "dimension", kVariantOptions_NativeFrame},
}};
}  // namespace detail

constexpr std::span<const EnumMeta> allEnums() noexcept { return detail::kAllEnums; }
constexpr std::span<const StructMeta> allStructs() noexcept { return detail::kAllStructs; }
inline constexpr std::span<const VariantMeta> allVariants() noexcept { return detail::kAllVariants; }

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

inline constexpr std::optional<VariantMeta> findVariantMeta(std::string_view name) noexcept {
    for (const auto& entry : detail::kAllVariants) {
        if (entry.name == name) return entry;
    }
    return std::nullopt;
}

}  // namespace nodetool::game::schema::reflect
