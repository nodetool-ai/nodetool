// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/src/native-game.ts
// Regenerate with: npx tsx packages/protocol/scripts/generate-native-game-cpp.ts

#include "NativeGameJsonCodec.h"

#include <cctype>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace nodetool::game::schema {

OpaqueJson fromJson_OpaqueJson(const nlohmann::json& val) {
    return OpaqueJson{val.dump()};
}

nlohmann::json toJson(const OpaqueJson& val) {
    if (val.raw.empty()) { return nlohmann::json(nullptr); }
    return nlohmann::json::parse(val.raw);
}

namespace detail {
[[maybe_unused]] inline std::string trimString(std::string_view sv) {
    size_t start = 0;
    while (start < sv.size() && std::isspace(static_cast<unsigned char>(sv[start]))) ++start;
    size_t end = sv.size();
    while (end > start && std::isspace(static_cast<unsigned char>(sv[end - 1]))) --end;
    return std::string(sv.substr(start, end - start));
}
[[maybe_unused]] inline int64_t toInt64(const nlohmann::json& v) {
    if (v.is_number_unsigned()) {
        const auto u = v.get<uint64_t>();
        if (u > static_cast<uint64_t>(std::numeric_limits<int64_t>::max())) {
            throw std::invalid_argument("JSON unsigned integer out of int64_t range");
        }
        return static_cast<int64_t>(u);
    }
    if (v.is_number_integer()) {
        return v.get<int64_t>();
    }
    if (v.is_number_float()) {
        const double d = v.get<double>();
        if (!std::isfinite(d) || std::trunc(d) != d ||
            d < -9007199254740992.0 || d > 9007199254740992.0) {
            throw std::invalid_argument("JSON float is not a safe exact int64_t");
        }
        return static_cast<int64_t>(d);
    }
    throw std::invalid_argument("JSON value is not a valid int64_t");
}
template <typename EnumT, typename ParseFn>
[[maybe_unused]] inline EnumT requireEnum(const nlohmann::json& v, ParseFn parseFn, const char* typeName) {
    if (!v.is_string()) {
        throw std::invalid_argument(std::string("Expected string for enum ") + typeName);
    }
    const auto& s = v.get_ref<const std::string&>();
    if (const auto parsed = parseFn(s)) {
        return *parsed;
    }
    throw std::invalid_argument(std::string("Invalid enum value for ") + typeName + ": " + s);
}
}  // namespace detail

std::string_view toJsonString(NativeGameBodyType value) noexcept {
    switch (value) {
    case NativeGameBodyType::Static: return "static";
    case NativeGameBodyType::Dynamic: return "dynamic";
    case NativeGameBodyType::Kinematic: return "kinematic";
    }
    return "";
}

std::optional<NativeGameBodyType> fromJsonString_NativeGameBodyType(std::string_view value) noexcept {
    if (value == "static") return NativeGameBodyType::Static;
    if (value == "dynamic") return NativeGameBodyType::Dynamic;
    if (value == "kinematic") return NativeGameBodyType::Kinematic;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameColliderOption0Shape value) noexcept {
    switch (value) {
    case NativeGameColliderOption0Shape::Box: return "box";
    case NativeGameColliderOption0Shape::Sphere: return "sphere";
    case NativeGameColliderOption0Shape::Capsule: return "capsule";
    }
    return "";
}

std::optional<NativeGameColliderOption0Shape> fromJsonString_NativeGameColliderOption0Shape(std::string_view value) noexcept {
    if (value == "box") return NativeGameColliderOption0Shape::Box;
    if (value == "sphere") return NativeGameColliderOption0Shape::Sphere;
    if (value == "capsule") return NativeGameColliderOption0Shape::Capsule;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameColliderSubShapeShape value) noexcept {
    switch (value) {
    case NativeGameColliderSubShapeShape::Box: return "box";
    case NativeGameColliderSubShapeShape::Sphere: return "sphere";
    case NativeGameColliderSubShapeShape::Capsule: return "capsule";
    }
    return "";
}

std::optional<NativeGameColliderSubShapeShape> fromJsonString_NativeGameColliderSubShapeShape(std::string_view value) noexcept {
    if (value == "box") return NativeGameColliderSubShapeShape::Box;
    if (value == "sphere") return NativeGameColliderSubShapeShape::Sphere;
    if (value == "capsule") return NativeGameColliderSubShapeShape::Capsule;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameVisualPrimitiveShape value) noexcept {
    switch (value) {
    case NativeGameVisualPrimitiveShape::Box: return "box";
    case NativeGameVisualPrimitiveShape::Sphere: return "sphere";
    case NativeGameVisualPrimitiveShape::Capsule: return "capsule";
    }
    return "";
}

std::optional<NativeGameVisualPrimitiveShape> fromJsonString_NativeGameVisualPrimitiveShape(std::string_view value) noexcept {
    if (value == "box") return NativeGameVisualPrimitiveShape::Box;
    if (value == "sphere") return NativeGameVisualPrimitiveShape::Sphere;
    if (value == "capsule") return NativeGameVisualPrimitiveShape::Capsule;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameMaterial3DAlphaMode value) noexcept {
    switch (value) {
    case NativeGameMaterial3DAlphaMode::Opaque: return "opaque";
    case NativeGameMaterial3DAlphaMode::Mask: return "mask";
    case NativeGameMaterial3DAlphaMode::Blend: return "blend";
    }
    return "";
}

std::optional<NativeGameMaterial3DAlphaMode> fromJsonString_NativeGameMaterial3DAlphaMode(std::string_view value) noexcept {
    if (value == "opaque") return NativeGameMaterial3DAlphaMode::Opaque;
    if (value == "mask") return NativeGameMaterial3DAlphaMode::Mask;
    if (value == "blend") return NativeGameMaterial3DAlphaMode::Blend;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameParticleEmitterSpace value) noexcept {
    switch (value) {
    case NativeGameParticleEmitterSpace::World: return "world";
    case NativeGameParticleEmitterSpace::Local: return "local";
    }
    return "";
}

std::optional<NativeGameParticleEmitterSpace> fromJsonString_NativeGameParticleEmitterSpace(std::string_view value) noexcept {
    if (value == "world") return NativeGameParticleEmitterSpace::World;
    if (value == "local") return NativeGameParticleEmitterSpace::Local;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameParticleEmitterBlend value) noexcept {
    switch (value) {
    case NativeGameParticleEmitterBlend::Normal: return "normal";
    case NativeGameParticleEmitterBlend::Additive: return "additive";
    }
    return "";
}

std::optional<NativeGameParticleEmitterBlend> fromJsonString_NativeGameParticleEmitterBlend(std::string_view value) noexcept {
    if (value == "normal") return NativeGameParticleEmitterBlend::Normal;
    if (value == "additive") return NativeGameParticleEmitterBlend::Additive;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameReplicationOwnerMode value) noexcept {
    switch (value) {
    case NativeGameReplicationOwnerMode::Server: return "server";
    case NativeGameReplicationOwnerMode::Player: return "player";
    case NativeGameReplicationOwnerMode::None: return "none";
    }
    return "";
}

std::optional<NativeGameReplicationOwnerMode> fromJsonString_NativeGameReplicationOwnerMode(std::string_view value) noexcept {
    if (value == "server") return NativeGameReplicationOwnerMode::Server;
    if (value == "player") return NativeGameReplicationOwnerMode::Player;
    if (value == "none") return NativeGameReplicationOwnerMode::None;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameReplicationPropertyValueType value) noexcept {
    switch (value) {
    case NativeGameReplicationPropertyValueType::Bool: return "bool";
    case NativeGameReplicationPropertyValueType::Number: return "number";
    case NativeGameReplicationPropertyValueType::String: return "string";
    }
    return "";
}

std::optional<NativeGameReplicationPropertyValueType> fromJsonString_NativeGameReplicationPropertyValueType(std::string_view value) noexcept {
    if (value == "bool") return NativeGameReplicationPropertyValueType::Bool;
    if (value == "number") return NativeGameReplicationPropertyValueType::Number;
    if (value == "string") return NativeGameReplicationPropertyValueType::String;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameReplicationPropertyAudience value) noexcept {
    switch (value) {
    case NativeGameReplicationPropertyAudience::All: return "all";
    case NativeGameReplicationPropertyAudience::Owner: return "owner";
    }
    return "";
}

std::optional<NativeGameReplicationPropertyAudience> fromJsonString_NativeGameReplicationPropertyAudience(std::string_view value) noexcept {
    if (value == "all") return NativeGameReplicationPropertyAudience::All;
    if (value == "owner") return NativeGameReplicationPropertyAudience::Owner;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameScriptLanguage value) noexcept {
    switch (value) {
    case NativeGameScriptLanguage::Js: return "js";
    case NativeGameScriptLanguage::Luau: return "luau";
    }
    return "";
}

std::optional<NativeGameScriptLanguage> fromJsonString_NativeGameScriptLanguage(std::string_view value) noexcept {
    if (value == "js") return NativeGameScriptLanguage::Js;
    if (value == "luau") return NativeGameScriptLanguage::Luau;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameAssetKind value) noexcept {
    switch (value) {
    case NativeGameAssetKind::Model: return "model";
    case NativeGameAssetKind::Image: return "image";
    case NativeGameAssetKind::Audio: return "audio";
    case NativeGameAssetKind::Font: return "font";
    case NativeGameAssetKind::Collider: return "collider";
    case NativeGameAssetKind::Buffer: return "buffer";
    }
    return "";
}

std::optional<NativeGameAssetKind> fromJsonString_NativeGameAssetKind(std::string_view value) noexcept {
    if (value == "model") return NativeGameAssetKind::Model;
    if (value == "image") return NativeGameAssetKind::Image;
    if (value == "audio") return NativeGameAssetKind::Audio;
    if (value == "font") return NativeGameAssetKind::Font;
    if (value == "collider") return NativeGameAssetKind::Collider;
    if (value == "buffer") return NativeGameAssetKind::Buffer;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameUiTreeNodesItemTextAlign value) noexcept {
    switch (value) {
    case NativeGameUiTreeNodesItemTextAlign::Left: return "left";
    case NativeGameUiTreeNodesItemTextAlign::Center: return "center";
    case NativeGameUiTreeNodesItemTextAlign::Right: return "right";
    }
    return "";
}

std::optional<NativeGameUiTreeNodesItemTextAlign> fromJsonString_NativeGameUiTreeNodesItemTextAlign(std::string_view value) noexcept {
    if (value == "left") return NativeGameUiTreeNodesItemTextAlign::Left;
    if (value == "center") return NativeGameUiTreeNodesItemTextAlign::Center;
    if (value == "right") return NativeGameUiTreeNodesItemTextAlign::Right;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameUiTreeNodesItemBarDirection value) noexcept {
    switch (value) {
    case NativeGameUiTreeNodesItemBarDirection::LeftToRight: return "leftToRight";
    case NativeGameUiTreeNodesItemBarDirection::RightToLeft: return "rightToLeft";
    case NativeGameUiTreeNodesItemBarDirection::BottomToTop: return "bottomToTop";
    case NativeGameUiTreeNodesItemBarDirection::TopToBottom: return "topToBottom";
    }
    return "";
}

std::optional<NativeGameUiTreeNodesItemBarDirection> fromJsonString_NativeGameUiTreeNodesItemBarDirection(std::string_view value) noexcept {
    if (value == "leftToRight") return NativeGameUiTreeNodesItemBarDirection::LeftToRight;
    if (value == "rightToLeft") return NativeGameUiTreeNodesItemBarDirection::RightToLeft;
    if (value == "bottomToTop") return NativeGameUiTreeNodesItemBarDirection::BottomToTop;
    if (value == "topToBottom") return NativeGameUiTreeNodesItemBarDirection::TopToBottom;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameTouchControlsLayout value) noexcept {
    switch (value) {
    case NativeGameTouchControlsLayout::TwinStick: return "twin_stick";
    case NativeGameTouchControlsLayout::DpadButtons: return "dpad_buttons";
    }
    return "";
}

std::optional<NativeGameTouchControlsLayout> fromJsonString_NativeGameTouchControlsLayout(std::string_view value) noexcept {
    if (value == "twin_stick") return NativeGameTouchControlsLayout::TwinStick;
    if (value == "dpad_buttons") return NativeGameTouchControlsLayout::DpadButtons;
    return std::nullopt;
}

std::string_view toJsonString(NativeGame2dEntityBody2dType value) noexcept {
    switch (value) {
    case NativeGame2dEntityBody2dType::Static: return "static";
    case NativeGame2dEntityBody2dType::Kinematic: return "kinematic";
    }
    return "";
}

std::optional<NativeGame2dEntityBody2dType> fromJsonString_NativeGame2dEntityBody2dType(std::string_view value) noexcept {
    if (value == "static") return NativeGame2dEntityBody2dType::Static;
    if (value == "kinematic") return NativeGame2dEntityBody2dType::Kinematic;
    return std::nullopt;
}

std::string_view toJsonString(NativeGame2dEntitySpriteBlend value) noexcept {
    switch (value) {
    case NativeGame2dEntitySpriteBlend::Normal: return "normal";
    case NativeGame2dEntitySpriteBlend::Additive: return "additive";
    }
    return "";
}

std::optional<NativeGame2dEntitySpriteBlend> fromJsonString_NativeGame2dEntitySpriteBlend(std::string_view value) noexcept {
    if (value == "normal") return NativeGame2dEntitySpriteBlend::Normal;
    if (value == "additive") return NativeGame2dEntitySpriteBlend::Additive;
    return std::nullopt;
}

std::string_view toJsonString(NativeGame2dEntitySpriteFaceMotion value) noexcept {
    switch (value) {
    case NativeGame2dEntitySpriteFaceMotion::Left: return "left";
    case NativeGame2dEntitySpriteFaceMotion::Right: return "right";
    }
    return "";
}

std::optional<NativeGame2dEntitySpriteFaceMotion> fromJsonString_NativeGame2dEntitySpriteFaceMotion(std::string_view value) noexcept {
    if (value == "left") return NativeGame2dEntitySpriteFaceMotion::Left;
    if (value == "right") return NativeGame2dEntitySpriteFaceMotion::Right;
    return std::nullopt;
}

std::string_view toJsonString(NativeGame2dSceneBackgroundsItemMode value) noexcept {
    switch (value) {
    case NativeGame2dSceneBackgroundsItemMode::None: return "none";
    case NativeGame2dSceneBackgroundsItemMode::Repeat: return "repeat";
    case NativeGame2dSceneBackgroundsItemMode::RepeatX: return "repeatX";
    case NativeGame2dSceneBackgroundsItemMode::Mirror: return "mirror";
    }
    return "";
}

std::optional<NativeGame2dSceneBackgroundsItemMode> fromJsonString_NativeGame2dSceneBackgroundsItemMode(std::string_view value) noexcept {
    if (value == "none") return NativeGame2dSceneBackgroundsItemMode::None;
    if (value == "repeat") return NativeGame2dSceneBackgroundsItemMode::Repeat;
    if (value == "repeatX") return NativeGame2dSceneBackgroundsItemMode::RepeatX;
    if (value == "mirror") return NativeGame2dSceneBackgroundsItemMode::Mirror;
    return std::nullopt;
}

std::string_view toJsonString(NativeGame2dSceneBackgroundsItemSampling value) noexcept {
    switch (value) {
    case NativeGame2dSceneBackgroundsItemSampling::Nearest: return "nearest";
    case NativeGame2dSceneBackgroundsItemSampling::Linear: return "linear";
    }
    return "";
}

std::optional<NativeGame2dSceneBackgroundsItemSampling> fromJsonString_NativeGame2dSceneBackgroundsItemSampling(std::string_view value) noexcept {
    if (value == "nearest") return NativeGame2dSceneBackgroundsItemSampling::Nearest;
    if (value == "linear") return NativeGame2dSceneBackgroundsItemSampling::Linear;
    return std::nullopt;
}

std::string_view toJsonString(NativeGame2dAssetSampling value) noexcept {
    switch (value) {
    case NativeGame2dAssetSampling::Nearest: return "nearest";
    case NativeGame2dAssetSampling::Linear: return "linear";
    }
    return "";
}

std::optional<NativeGame2dAssetSampling> fromJsonString_NativeGame2dAssetSampling(std::string_view value) noexcept {
    if (value == "nearest") return NativeGame2dAssetSampling::Nearest;
    if (value == "linear") return NativeGame2dAssetSampling::Linear;
    return std::nullopt;
}

std::string_view toJsonString(NativeSaveScope value) noexcept {
    switch (value) {
    case NativeSaveScope::Progress: return "progress";
    case NativeSaveScope::Settings: return "settings";
    }
    return "";
}

std::optional<NativeSaveScope> fromJsonString_NativeSaveScope(std::string_view value) noexcept {
    if (value == "progress") return NativeSaveScope::Progress;
    if (value == "settings") return NativeSaveScope::Settings;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameEventOption0Phase value) noexcept {
    switch (value) {
    case NativeGameEventOption0Phase::Enter: return "enter";
    case NativeGameEventOption0Phase::Stay: return "stay";
    case NativeGameEventOption0Phase::Exit: return "exit";
    }
    return "";
}

std::optional<NativeGameEventOption0Phase> fromJsonString_NativeGameEventOption0Phase(std::string_view value) noexcept {
    if (value == "enter") return NativeGameEventOption0Phase::Enter;
    if (value == "stay") return NativeGameEventOption0Phase::Stay;
    if (value == "exit") return NativeGameEventOption0Phase::Exit;
    return std::nullopt;
}

std::string_view toJsonString(NativeGameParticleSampleBlend value) noexcept {
    switch (value) {
    case NativeGameParticleSampleBlend::Normal: return "normal";
    case NativeGameParticleSampleBlend::Additive: return "additive";
    }
    return "";
}

std::optional<NativeGameParticleSampleBlend> fromJsonString_NativeGameParticleSampleBlend(std::string_view value) noexcept {
    if (value == "normal") return NativeGameParticleSampleBlend::Normal;
    if (value == "additive") return NativeGameParticleSampleBlend::Additive;
    return std::nullopt;
}

NativeGameEnvironment3DAmbient fromJson_NativeGameEnvironment3DAmbient(const nlohmann::json& obj) {
    NativeGameEnvironment3DAmbient out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEnvironment3DAmbient::kOmitted_color);
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DAmbient::kOmitted_intensity);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEnvironment3DAmbient(const NativeGameEnvironment3DAmbient& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEnvironment3DAmbient::kOmitted_color)) {
        obj["color"] = nlohmann::json(value.color);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DAmbient::kOmitted_intensity)) {
        obj["intensity"] = nlohmann::json(value.intensity);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEnvironment3DAmbient& value) { return toJson_NativeGameEnvironment3DAmbient(value); }

NativeGameEnvironment3DFog fromJson_NativeGameEnvironment3DFog(const nlohmann::json& obj) {
    NativeGameEnvironment3DFog out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEnvironment3DFog::kOmitted_kind);
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEnvironment3DFog::kOmitted_color);
            }
        }
        else if (key == "density") {
            if (val.is_number()) {
                out.density = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DFog::kOmitted_density);
            }
        }
        else if (key == "baseHeight") {
            if (val.is_number()) {
                out.baseHeight = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DFog::kOmitted_baseHeight);
            }
        }
        else if (key == "heightFalloff") {
            if (val.is_number()) {
                out.heightFalloff = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DFog::kOmitted_heightFalloff);
            }
        }
        else if (key == "maxOpacity") {
            if (val.is_number()) {
                out.maxOpacity = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DFog::kOmitted_maxOpacity);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEnvironment3DFog(const NativeGameEnvironment3DFog& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEnvironment3DFog::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DFog::kOmitted_color)) {
        obj["color"] = nlohmann::json(value.color);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DFog::kOmitted_density)) {
        obj["density"] = nlohmann::json(value.density);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DFog::kOmitted_baseHeight)) {
        obj["baseHeight"] = nlohmann::json(value.baseHeight);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DFog::kOmitted_heightFalloff)) {
        obj["heightFalloff"] = nlohmann::json(value.heightFalloff);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DFog::kOmitted_maxOpacity)) {
        obj["maxOpacity"] = nlohmann::json(value.maxOpacity);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEnvironment3DFog& value) { return toJson_NativeGameEnvironment3DFog(value); }

NativeGameEnvironment3DShadowsMapSize fromJson_NativeGameEnvironment3DShadowsMapSize(const nlohmann::json& val) {
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameEnvironment3DShadowsMapSize(const NativeGameEnvironment3DShadowsMapSize& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, int64_t>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameEnvironment3DShadowsMapSize& val) { return toJson_NativeGameEnvironment3DShadowsMapSize(val); }

NativeGameEnvironment3DShadowsCascades fromJson_NativeGameEnvironment3DShadowsCascades(const nlohmann::json& obj) {
    NativeGameEnvironment3DShadowsCascades out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameEnvironment3DShadowsCascades::kOmitted_count);
            }
        }
        else if (key == "split") {
            if (val.is_number()) {
                out.split = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DShadowsCascades::kOmitted_split);
            }
        }
        else if (key == "maxDistance") {
            if (val.is_number()) {
                out.maxDistance = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DShadowsCascades::kOmitted_maxDistance);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEnvironment3DShadowsCascades(const NativeGameEnvironment3DShadowsCascades& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEnvironment3DShadowsCascades::kOmitted_count)) {
        obj["count"] = nlohmann::json(value.count);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DShadowsCascades::kOmitted_split)) {
        obj["split"] = nlohmann::json(value.split);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DShadowsCascades::kOmitted_maxDistance)) {
        obj["maxDistance"] = nlohmann::json(value.maxDistance);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEnvironment3DShadowsCascades& value) { return toJson_NativeGameEnvironment3DShadowsCascades(value); }

NativeGameEnvironment3DShadows fromJson_NativeGameEnvironment3DShadows(const nlohmann::json& obj) {
    NativeGameEnvironment3DShadows out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "enabled") {
            if (val.is_boolean()) {
                out.enabled = val.get<bool>();
                out.omittedFields_.reset(NativeGameEnvironment3DShadows::kOmitted_enabled);
            }
        }
        else if (key == "mapSize") {
            out.mapSize = fromJson_NativeGameEnvironment3DShadowsMapSize(val);
            out.omittedFields_.reset(NativeGameEnvironment3DShadows::kOmitted_mapSize);
        }
        else if (key == "extent") {
            if (val.is_number()) {
                out.extent = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DShadows::kOmitted_extent);
            }
        }
        else if (key == "cascades") {
            if (val.is_object()) {
                out.cascades = fromJson_NativeGameEnvironment3DShadowsCascades(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEnvironment3DShadows(const NativeGameEnvironment3DShadows& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEnvironment3DShadows::kOmitted_enabled)) {
        obj["enabled"] = nlohmann::json(value.enabled);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DShadows::kOmitted_mapSize)) {
        obj["mapSize"] = toJson_NativeGameEnvironment3DShadowsMapSize(value.mapSize);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DShadows::kOmitted_extent)) {
        obj["extent"] = nlohmann::json(value.extent);
    }
    if (value.cascades.has_value()) {
        obj["cascades"] = toJson_NativeGameEnvironment3DShadowsCascades(*value.cascades);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEnvironment3DShadows& value) { return toJson_NativeGameEnvironment3DShadows(value); }

NativeGameEnvironment3DSkyColor fromJson_NativeGameEnvironment3DSkyColor(const nlohmann::json& obj) {
    NativeGameEnvironment3DSkyColor out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEnvironment3DSkyColor::kOmitted_kind);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEnvironment3DSkyColor(const NativeGameEnvironment3DSkyColor& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEnvironment3DSkyColor::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEnvironment3DSkyColor& value) { return toJson_NativeGameEnvironment3DSkyColor(value); }

NativeGameEnvironment3DSkyProcedural fromJson_NativeGameEnvironment3DSkyProcedural(const nlohmann::json& obj) {
    NativeGameEnvironment3DSkyProcedural out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEnvironment3DSkyProcedural::kOmitted_kind);
            }
        }
        else if (key == "sunEntityId") {
            if (val.is_string()) {
                out.sunEntityId = val.get<std::string>();
            }
        }
        else if (key == "turbidity") {
            if (val.is_number()) {
                out.turbidity = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DSkyProcedural::kOmitted_turbidity);
            }
        }
        else if (key == "rayleigh") {
            if (val.is_number()) {
                out.rayleigh = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DSkyProcedural::kOmitted_rayleigh);
            }
        }
        else if (key == "groundColor") {
            if (val.is_string()) {
                out.groundColor = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEnvironment3DSkyProcedural::kOmitted_groundColor);
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DSkyProcedural::kOmitted_intensity);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEnvironment3DSkyProcedural(const NativeGameEnvironment3DSkyProcedural& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEnvironment3DSkyProcedural::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.sunEntityId.has_value()) {
        obj["sunEntityId"] = nlohmann::json(*value.sunEntityId);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DSkyProcedural::kOmitted_turbidity)) {
        obj["turbidity"] = nlohmann::json(value.turbidity);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DSkyProcedural::kOmitted_rayleigh)) {
        obj["rayleigh"] = nlohmann::json(value.rayleigh);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DSkyProcedural::kOmitted_groundColor)) {
        obj["groundColor"] = nlohmann::json(value.groundColor);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DSkyProcedural::kOmitted_intensity)) {
        obj["intensity"] = nlohmann::json(value.intensity);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEnvironment3DSkyProcedural& value) { return toJson_NativeGameEnvironment3DSkyProcedural(value); }

NativeGameEnvironment3DSky fromJson_NativeGameEnvironment3DSky(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "color") {
                return fromJson_NativeGameEnvironment3DSkyColor(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "procedural") {
                return fromJson_NativeGameEnvironment3DSkyProcedural(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameEnvironment3DSky(const NativeGameEnvironment3DSky& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameEnvironment3DSkyColor>) {
            return toJson_NativeGameEnvironment3DSkyColor(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameEnvironment3DSkyProcedural>) {
            return toJson_NativeGameEnvironment3DSkyProcedural(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameEnvironment3DSky& val) { return toJson_NativeGameEnvironment3DSky(val); }

NativeGameEnvironment3DPostProcessingBloom fromJson_NativeGameEnvironment3DPostProcessingBloom(const nlohmann::json& obj) {
    NativeGameEnvironment3DPostProcessingBloom out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "threshold") {
            if (val.is_number()) {
                out.threshold = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DPostProcessingBloom::kOmitted_threshold);
            }
        }
        else if (key == "softness") {
            if (val.is_number()) {
                out.softness = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DPostProcessingBloom::kOmitted_softness);
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DPostProcessingBloom::kOmitted_radius);
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DPostProcessingBloom::kOmitted_intensity);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEnvironment3DPostProcessingBloom(const NativeGameEnvironment3DPostProcessingBloom& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEnvironment3DPostProcessingBloom::kOmitted_threshold)) {
        obj["threshold"] = nlohmann::json(value.threshold);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DPostProcessingBloom::kOmitted_softness)) {
        obj["softness"] = nlohmann::json(value.softness);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DPostProcessingBloom::kOmitted_radius)) {
        obj["radius"] = nlohmann::json(value.radius);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DPostProcessingBloom::kOmitted_intensity)) {
        obj["intensity"] = nlohmann::json(value.intensity);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEnvironment3DPostProcessingBloom& value) { return toJson_NativeGameEnvironment3DPostProcessingBloom(value); }

NativeGameEnvironment3DPostProcessingVignette fromJson_NativeGameEnvironment3DPostProcessingVignette(const nlohmann::json& obj) {
    NativeGameEnvironment3DPostProcessingVignette out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DPostProcessingVignette::kOmitted_intensity);
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DPostProcessingVignette::kOmitted_radius);
            }
        }
        else if (key == "softness") {
            if (val.is_number()) {
                out.softness = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DPostProcessingVignette::kOmitted_softness);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEnvironment3DPostProcessingVignette(const NativeGameEnvironment3DPostProcessingVignette& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEnvironment3DPostProcessingVignette::kOmitted_intensity)) {
        obj["intensity"] = nlohmann::json(value.intensity);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DPostProcessingVignette::kOmitted_radius)) {
        obj["radius"] = nlohmann::json(value.radius);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DPostProcessingVignette::kOmitted_softness)) {
        obj["softness"] = nlohmann::json(value.softness);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEnvironment3DPostProcessingVignette& value) { return toJson_NativeGameEnvironment3DPostProcessingVignette(value); }

NativeGameEnvironment3DPostProcessing fromJson_NativeGameEnvironment3DPostProcessing(const nlohmann::json& obj) {
    NativeGameEnvironment3DPostProcessing out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "enabled") {
            if (val.is_boolean()) {
                out.enabled = val.get<bool>();
                out.omittedFields_.reset(NativeGameEnvironment3DPostProcessing::kOmitted_enabled);
            }
        }
        else if (key == "exposure") {
            if (val.is_number()) {
                out.exposure = val.get<double>();
                out.omittedFields_.reset(NativeGameEnvironment3DPostProcessing::kOmitted_exposure);
            }
        }
        else if (key == "toneMapping") {
            if (val.is_string()) {
                out.toneMapping = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEnvironment3DPostProcessing::kOmitted_toneMapping);
            }
        }
        else if (key == "bloom") {
            if (val.is_object()) {
                out.bloom = fromJson_NativeGameEnvironment3DPostProcessingBloom(val);
            }
        }
        else if (key == "vignette") {
            if (val.is_object()) {
                out.vignette = fromJson_NativeGameEnvironment3DPostProcessingVignette(val);
            }
        }
        else if (key == "antialias") {
            if (val.is_string()) {
                out.antialias = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEnvironment3DPostProcessing::kOmitted_antialias);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEnvironment3DPostProcessing(const NativeGameEnvironment3DPostProcessing& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEnvironment3DPostProcessing::kOmitted_enabled)) {
        obj["enabled"] = nlohmann::json(value.enabled);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DPostProcessing::kOmitted_exposure)) {
        obj["exposure"] = nlohmann::json(value.exposure);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DPostProcessing::kOmitted_toneMapping)) {
        obj["toneMapping"] = nlohmann::json(value.toneMapping);
    }
    if (value.bloom.has_value()) {
        obj["bloom"] = toJson_NativeGameEnvironment3DPostProcessingBloom(*value.bloom);
    }
    if (value.vignette.has_value()) {
        obj["vignette"] = toJson_NativeGameEnvironment3DPostProcessingVignette(*value.vignette);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3DPostProcessing::kOmitted_antialias)) {
        obj["antialias"] = nlohmann::json(value.antialias);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEnvironment3DPostProcessing& value) { return toJson_NativeGameEnvironment3DPostProcessing(value); }

NativeGameEnvironment3D fromJson_NativeGameEnvironment3D(const nlohmann::json& obj) {
    NativeGameEnvironment3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "background") {
            if (val.is_string()) {
                out.background = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEnvironment3D::kOmitted_background);
            }
        }
        else if (key == "ambient") {
            if (val.is_object()) {
                out.ambient = fromJson_NativeGameEnvironment3DAmbient(val);
                out.omittedFields_.reset(NativeGameEnvironment3D::kOmitted_ambient);
            }
        }
        else if (key == "fog") {
            if (val.is_object()) {
                out.fog = fromJson_NativeGameEnvironment3DFog(val);
            }
        }
        else if (key == "shadows") {
            if (val.is_object()) {
                out.shadows = fromJson_NativeGameEnvironment3DShadows(val);
                out.omittedFields_.reset(NativeGameEnvironment3D::kOmitted_shadows);
            }
        }
        else if (key == "sky") {
            out.sky = fromJson_NativeGameEnvironment3DSky(val);
        }
        else if (key == "postProcessing") {
            if (val.is_object()) {
                out.postProcessing = fromJson_NativeGameEnvironment3DPostProcessing(val);
                out.omittedFields_.reset(NativeGameEnvironment3D::kOmitted_postProcessing);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEnvironment3D(const NativeGameEnvironment3D& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEnvironment3D::kOmitted_background)) {
        obj["background"] = nlohmann::json(value.background);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3D::kOmitted_ambient)) {
        obj["ambient"] = toJson_NativeGameEnvironment3DAmbient(value.ambient);
    }
    if (value.fog.has_value()) {
        obj["fog"] = toJson_NativeGameEnvironment3DFog(*value.fog);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3D::kOmitted_shadows)) {
        obj["shadows"] = toJson_NativeGameEnvironment3DShadows(value.shadows);
    }
    if (value.sky.has_value()) {
        obj["sky"] = toJson_NativeGameEnvironment3DSky(*value.sky);
    }
    if (!value.omittedFields_.test(NativeGameEnvironment3D::kOmitted_postProcessing)) {
        obj["postProcessing"] = toJson_NativeGameEnvironment3DPostProcessing(value.postProcessing);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEnvironment3D& value) { return toJson_NativeGameEnvironment3D(value); }

NativeGameJoint3D fromJson_NativeGameJoint3D(const nlohmann::json& obj) {
    NativeGameJoint3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameJoint3D::kOmitted_id);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameJoint3D::kOmitted_kind);
            }
        }
        else if (key == "entityA") {
            if (val.is_string()) {
                out.entityA = val.get<std::string>();
                out.omittedFields_.reset(NativeGameJoint3D::kOmitted_entityA);
            }
        }
        else if (key == "entityB") {
            if (val.is_string()) {
                out.entityB = val.get<std::string>();
            }
        }
        else if (key == "anchorA") {
            if ((val.is_array() && val.size() == 3)) {
                out.anchorA = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameJoint3D::kOmitted_anchorA);
            }
        }
        else if (key == "anchorB") {
            if ((val.is_array() && val.size() == 3)) {
                out.anchorB = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameJoint3D::kOmitted_anchorB);
            }
        }
        else if (key == "axisA") {
            if ((val.is_array() && val.size() == 3)) {
                out.axisA = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameJoint3D::kOmitted_axisA);
            }
        }
        else if (key == "axisB") {
            if ((val.is_array() && val.size() == 3)) {
                out.axisB = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameJoint3D::kOmitted_axisB);
            }
        }
        else if (key == "minAngle") {
            if (val.is_number()) {
                out.minAngle = val.get<double>();
            }
        }
        else if (key == "maxAngle") {
            if (val.is_number()) {
                out.maxAngle = val.get<double>();
            }
        }
        else if (key == "motorEnabled") {
            if (val.is_boolean()) {
                out.motorEnabled = val.get<bool>();
            }
        }
        else if (key == "motorTargetVelocity") {
            if (val.is_number()) {
                out.motorTargetVelocity = val.get<double>();
            }
        }
        else if (key == "maxMotorTorque") {
            if (val.is_number()) {
                out.maxMotorTorque = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameJoint3D(const NativeGameJoint3D& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameJoint3D::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGameJoint3D::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameJoint3D::kOmitted_entityA)) {
        obj["entityA"] = nlohmann::json(value.entityA);
    }
    if (value.entityB.has_value()) {
        obj["entityB"] = nlohmann::json(*value.entityB);
    }
    if (!value.omittedFields_.test(NativeGameJoint3D::kOmitted_anchorA)) {
        obj["anchorA"] = [&]() { const auto& tup = (value.anchorA); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameJoint3D::kOmitted_anchorB)) {
        obj["anchorB"] = [&]() { const auto& tup = (value.anchorB); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameJoint3D::kOmitted_axisA)) {
        obj["axisA"] = [&]() { const auto& tup = (value.axisA); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameJoint3D::kOmitted_axisB)) {
        obj["axisB"] = [&]() { const auto& tup = (value.axisB); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (value.minAngle.has_value()) {
        obj["minAngle"] = nlohmann::json(*value.minAngle);
    }
    if (value.maxAngle.has_value()) {
        obj["maxAngle"] = nlohmann::json(*value.maxAngle);
    }
    if (value.motorEnabled.has_value()) {
        obj["motorEnabled"] = nlohmann::json(*value.motorEnabled);
    }
    if (value.motorTargetVelocity.has_value()) {
        obj["motorTargetVelocity"] = nlohmann::json(*value.motorTargetVelocity);
    }
    if (value.maxMotorTorque.has_value()) {
        obj["maxMotorTorque"] = nlohmann::json(*value.maxMotorTorque);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameJoint3D& value) { return toJson_NativeGameJoint3D(value); }

NativeGameTransform fromJson_NativeGameTransform(const nlohmann::json& obj) {
    NativeGameTransform out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "position") {
            if ((val.is_array() && val.size() == 3)) {
                out.position = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameTransform::kOmitted_position);
            }
        }
        else if (key == "rotation") {
            if ((val.is_array() && val.size() == 4)) {
                out.rotation = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(NativeGameTransform::kOmitted_rotation);
            }
        }
        else if (key == "scale") {
            if ((val.is_array() && val.size() == 3)) {
                out.scale = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameTransform::kOmitted_scale);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameTransform(const NativeGameTransform& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameTransform::kOmitted_position)) {
        obj["position"] = [&]() { const auto& tup = (value.position); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameTransform::kOmitted_rotation)) {
        obj["rotation"] = [&]() { const auto& tup = (value.rotation); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameTransform::kOmitted_scale)) {
        obj["scale"] = [&]() { const auto& tup = (value.scale); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameTransform& value) { return toJson_NativeGameTransform(value); }

NativeGameBehavior fromJson_NativeGameBehavior(const nlohmann::json& obj) {
    NativeGameBehavior out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameBehavior::kOmitted_id);
            }
        }
        else if (key == "scriptId") {
            if (val.is_string()) {
                out.scriptId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameBehavior::kOmitted_scriptId);
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
                out.omittedFields_.reset(NativeGameBehavior::kOmitted_props);
            }
        }
        else if (key == "maxCommands") {
            if (val.is_number()) {
                out.maxCommands = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameBehavior::kOmitted_maxCommands);
            }
        }
        else if (key == "maxTickMs") {
            if (val.is_number()) {
                out.maxTickMs = val.get<double>();
                out.omittedFields_.reset(NativeGameBehavior::kOmitted_maxTickMs);
            }
        }
        else if (key == "maxStateBytes") {
            if (val.is_number()) {
                out.maxStateBytes = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameBehavior::kOmitted_maxStateBytes);
            }
        }
        else if (key == "maxTimers") {
            if (val.is_number()) {
                out.maxTimers = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameBehavior::kOmitted_maxTimers);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameBehavior(const NativeGameBehavior& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameBehavior::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGameBehavior::kOmitted_scriptId)) {
        obj["scriptId"] = nlohmann::json(value.scriptId);
    }
    if (!value.omittedFields_.test(NativeGameBehavior::kOmitted_props)) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.props)) { o[mk] = toJson(mv); } return o; }();
    }
    if (!value.omittedFields_.test(NativeGameBehavior::kOmitted_maxCommands)) {
        obj["maxCommands"] = nlohmann::json(value.maxCommands);
    }
    if (!value.omittedFields_.test(NativeGameBehavior::kOmitted_maxTickMs)) {
        obj["maxTickMs"] = nlohmann::json(value.maxTickMs);
    }
    if (!value.omittedFields_.test(NativeGameBehavior::kOmitted_maxStateBytes)) {
        obj["maxStateBytes"] = nlohmann::json(value.maxStateBytes);
    }
    if (!value.omittedFields_.test(NativeGameBehavior::kOmitted_maxTimers)) {
        obj["maxTimers"] = nlohmann::json(value.maxTimers);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameBehavior& value) { return toJson_NativeGameBehavior(value); }

NativeGamePrefabOverride fromJson_NativeGamePrefabOverride(const nlohmann::json& obj) {
    NativeGamePrefabOverride out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(NativeGamePrefabOverride::kOmitted_entityId);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            }
        }
        else if (key == "transform") {
            if (val.is_object()) {
                out.transform = fromJson_NativeGameTransform(val);
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            }
        }
        else if (key == "behaviors") {
            if (val.is_array()) {
                out.behaviors = [&]() { std::vector<NativeGameBehavior> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameBehavior(el)); } return v; }();
            }
        }
        else if (key == "assetIds") {
            if (val.is_array()) {
                out.assetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGamePrefabOverride(const NativeGamePrefabOverride& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGamePrefabOverride::kOmitted_entityId)) {
        obj["entityId"] = nlohmann::json(value.entityId);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.transform.has_value()) {
        obj["transform"] = toJson_NativeGameTransform(*value.transform);
    }
    if (value.props.has_value()) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.props)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.behaviors.has_value()) {
        obj["behaviors"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.behaviors)) { a.push_back(toJson_NativeGameBehavior(el)); } return a; }();
    }
    if (value.assetIds.has_value()) {
        obj["assetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.assetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGamePrefabOverride& value) { return toJson_NativeGamePrefabOverride(value); }

NativeGameBody fromJson_NativeGameBody(const nlohmann::json& obj) {
    NativeGameBody out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameBodyType(val.get_ref<const std::string&>())) {
                    out.type = *parsed;
                    out.omittedFields_.reset(NativeGameBody::kOmitted_type);
                }
            }
        }
        else if (key == "mass") {
            if (val.is_number()) {
                out.mass = val.get<double>();
                out.omittedFields_.reset(NativeGameBody::kOmitted_mass);
            }
        }
        else if (key == "velocity") {
            if ((val.is_array() && val.size() == 3)) {
                out.velocity = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameBody::kOmitted_velocity);
            }
        }
        else if (key == "materialId") {
            if (val.is_string()) {
                out.materialId = val.get<std::string>();
            }
        }
        else if (key == "friction") {
            if (val.is_number()) {
                out.friction = val.get<double>();
            }
        }
        else if (key == "restitution") {
            if (val.is_number()) {
                out.restitution = val.get<double>();
            }
        }
        else if (key == "linearDamping") {
            if (val.is_number()) {
                out.linearDamping = val.get<double>();
            }
        }
        else if (key == "angularDamping") {
            if (val.is_number()) {
                out.angularDamping = val.get<double>();
            }
        }
        else if (key == "density") {
            if (val.is_number()) {
                out.density = val.get<double>();
            }
        }
        else if (key == "angularVelocity") {
            if ((val.is_array() && val.size() == 3)) {
                out.angularVelocity = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
            }
        }
        else if (key == "ccd") {
            if (val.is_boolean()) {
                out.ccd = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameBody(const NativeGameBody& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameBody::kOmitted_type)) {
        obj["type"] = nlohmann::json(std::string(toJsonString(value.type)));
    }
    if (!value.omittedFields_.test(NativeGameBody::kOmitted_mass)) {
        obj["mass"] = nlohmann::json(value.mass);
    }
    if (!value.omittedFields_.test(NativeGameBody::kOmitted_velocity)) {
        obj["velocity"] = [&]() { const auto& tup = (value.velocity); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (value.materialId.has_value()) {
        obj["materialId"] = nlohmann::json(*value.materialId);
    }
    if (value.friction.has_value()) {
        obj["friction"] = nlohmann::json(*value.friction);
    }
    if (value.restitution.has_value()) {
        obj["restitution"] = nlohmann::json(*value.restitution);
    }
    if (value.linearDamping.has_value()) {
        obj["linearDamping"] = nlohmann::json(*value.linearDamping);
    }
    if (value.angularDamping.has_value()) {
        obj["angularDamping"] = nlohmann::json(*value.angularDamping);
    }
    if (value.density.has_value()) {
        obj["density"] = nlohmann::json(*value.density);
    }
    if (value.angularVelocity.has_value()) {
        obj["angularVelocity"] = [&]() { const auto& tup = (*value.angularVelocity); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (value.ccd.has_value()) {
        obj["ccd"] = nlohmann::json(*value.ccd);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameBody& value) { return toJson_NativeGameBody(value); }

NativeGameColliderOption0 fromJson_NativeGameColliderOption0(const nlohmann::json& obj) {
    NativeGameColliderOption0 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "shape") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameColliderOption0Shape(val.get_ref<const std::string&>())) {
                    out.shape = *parsed;
                    out.omittedFields_.reset(NativeGameColliderOption0::kOmitted_shape);
                }
            }
        }
        else if (key == "halfExtents") {
            if ((val.is_array() && val.size() == 3)) {
                out.halfExtents = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameColliderOption0::kOmitted_halfExtents);
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(NativeGameColliderOption0::kOmitted_radius);
            }
        }
        else if (key == "halfHeight") {
            if (val.is_number()) {
                out.halfHeight = val.get<double>();
                out.omittedFields_.reset(NativeGameColliderOption0::kOmitted_halfHeight);
            }
        }
        else if (key == "sensor") {
            if (val.is_boolean()) {
                out.sensor = val.get<bool>();
                out.omittedFields_.reset(NativeGameColliderOption0::kOmitted_sensor);
            }
        }
        else if (key == "layer") {
            if (val.is_number()) {
                out.layer = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameColliderOption0::kOmitted_layer);
            }
        }
        else if (key == "mask") {
            if (val.is_number()) {
                out.mask = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameColliderOption0::kOmitted_mask);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameColliderOption0(const NativeGameColliderOption0& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameColliderOption0::kOmitted_shape)) {
        obj["shape"] = nlohmann::json(std::string(toJsonString(value.shape)));
    }
    if (!value.omittedFields_.test(NativeGameColliderOption0::kOmitted_halfExtents)) {
        obj["halfExtents"] = [&]() { const auto& tup = (value.halfExtents); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameColliderOption0::kOmitted_radius)) {
        obj["radius"] = nlohmann::json(value.radius);
    }
    if (!value.omittedFields_.test(NativeGameColliderOption0::kOmitted_halfHeight)) {
        obj["halfHeight"] = nlohmann::json(value.halfHeight);
    }
    if (!value.omittedFields_.test(NativeGameColliderOption0::kOmitted_sensor)) {
        obj["sensor"] = nlohmann::json(value.sensor);
    }
    if (!value.omittedFields_.test(NativeGameColliderOption0::kOmitted_layer)) {
        obj["layer"] = nlohmann::json(value.layer);
    }
    if (!value.omittedFields_.test(NativeGameColliderOption0::kOmitted_mask)) {
        obj["mask"] = nlohmann::json(value.mask);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameColliderOption0& value) { return toJson_NativeGameColliderOption0(value); }

NativeGameColliderOption1 fromJson_NativeGameColliderOption1(const nlohmann::json& obj) {
    NativeGameColliderOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "shape") {
            if (val.is_string()) {
                out.shape = val.get<std::string>();
                out.omittedFields_.reset(NativeGameColliderOption1::kOmitted_shape);
            }
        }
        else if (key == "vertices") {
            if (val.is_array()) {
                out.vertices = [&]() { std::vector<std::array<double, 3>> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(std::array<double, 3>{el.at(0).get<double>(), el.at(1).get<double>(), el.at(2).get<double>()}); } return v; }();
                out.omittedFields_.reset(NativeGameColliderOption1::kOmitted_vertices);
            }
        }
        else if (key == "indices") {
            if (val.is_array()) {
                out.indices = [&]() { std::vector<int64_t> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::toInt64(el)); } return v; }();
                out.omittedFields_.reset(NativeGameColliderOption1::kOmitted_indices);
            }
        }
        else if (key == "sensor") {
            if (val.is_boolean()) {
                out.sensor = val.get<bool>();
                out.omittedFields_.reset(NativeGameColliderOption1::kOmitted_sensor);
            }
        }
        else if (key == "layer") {
            if (val.is_number()) {
                out.layer = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameColliderOption1::kOmitted_layer);
            }
        }
        else if (key == "mask") {
            if (val.is_number()) {
                out.mask = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameColliderOption1::kOmitted_mask);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameColliderOption1(const NativeGameColliderOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameColliderOption1::kOmitted_shape)) {
        obj["shape"] = nlohmann::json(value.shape);
    }
    if (!value.omittedFields_.test(NativeGameColliderOption1::kOmitted_vertices)) {
        obj["vertices"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.vertices)) { a.push_back([&]() { const auto& tup = (el); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }()); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGameColliderOption1::kOmitted_indices)) {
        obj["indices"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.indices)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGameColliderOption1::kOmitted_sensor)) {
        obj["sensor"] = nlohmann::json(value.sensor);
    }
    if (!value.omittedFields_.test(NativeGameColliderOption1::kOmitted_layer)) {
        obj["layer"] = nlohmann::json(value.layer);
    }
    if (!value.omittedFields_.test(NativeGameColliderOption1::kOmitted_mask)) {
        obj["mask"] = nlohmann::json(value.mask);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameColliderOption1& value) { return toJson_NativeGameColliderOption1(value); }

NativeGameColliderSubShape fromJson_NativeGameColliderSubShape(const nlohmann::json& obj) {
    NativeGameColliderSubShape out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "shape") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameColliderSubShapeShape(val.get_ref<const std::string&>())) {
                    out.shape = *parsed;
                    out.omittedFields_.reset(NativeGameColliderSubShape::kOmitted_shape);
                }
            }
        }
        else if (key == "position") {
            if ((val.is_array() && val.size() == 3)) {
                out.position = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameColliderSubShape::kOmitted_position);
            }
        }
        else if (key == "rotation") {
            if ((val.is_array() && val.size() == 4)) {
                out.rotation = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(NativeGameColliderSubShape::kOmitted_rotation);
            }
        }
        else if (key == "halfExtents") {
            if ((val.is_array() && val.size() == 3)) {
                out.halfExtents = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameColliderSubShape::kOmitted_halfExtents);
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(NativeGameColliderSubShape::kOmitted_radius);
            }
        }
        else if (key == "halfHeight") {
            if (val.is_number()) {
                out.halfHeight = val.get<double>();
                out.omittedFields_.reset(NativeGameColliderSubShape::kOmitted_halfHeight);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameColliderSubShape(const NativeGameColliderSubShape& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameColliderSubShape::kOmitted_shape)) {
        obj["shape"] = nlohmann::json(std::string(toJsonString(value.shape)));
    }
    if (!value.omittedFields_.test(NativeGameColliderSubShape::kOmitted_position)) {
        obj["position"] = [&]() { const auto& tup = (value.position); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameColliderSubShape::kOmitted_rotation)) {
        obj["rotation"] = [&]() { const auto& tup = (value.rotation); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameColliderSubShape::kOmitted_halfExtents)) {
        obj["halfExtents"] = [&]() { const auto& tup = (value.halfExtents); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameColliderSubShape::kOmitted_radius)) {
        obj["radius"] = nlohmann::json(value.radius);
    }
    if (!value.omittedFields_.test(NativeGameColliderSubShape::kOmitted_halfHeight)) {
        obj["halfHeight"] = nlohmann::json(value.halfHeight);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameColliderSubShape& value) { return toJson_NativeGameColliderSubShape(value); }

NativeGameColliderOption2 fromJson_NativeGameColliderOption2(const nlohmann::json& obj) {
    NativeGameColliderOption2 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "shape") {
            if (val.is_string()) {
                out.shape = val.get<std::string>();
                out.omittedFields_.reset(NativeGameColliderOption2::kOmitted_shape);
            }
        }
        else if (key == "shapes") {
            if (val.is_array()) {
                out.shapes = [&]() { std::vector<NativeGameColliderSubShape> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameColliderSubShape(el)); } return v; }();
                out.omittedFields_.reset(NativeGameColliderOption2::kOmitted_shapes);
            }
        }
        else if (key == "sensor") {
            if (val.is_boolean()) {
                out.sensor = val.get<bool>();
                out.omittedFields_.reset(NativeGameColliderOption2::kOmitted_sensor);
            }
        }
        else if (key == "layer") {
            if (val.is_number()) {
                out.layer = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameColliderOption2::kOmitted_layer);
            }
        }
        else if (key == "mask") {
            if (val.is_number()) {
                out.mask = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameColliderOption2::kOmitted_mask);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameColliderOption2(const NativeGameColliderOption2& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameColliderOption2::kOmitted_shape)) {
        obj["shape"] = nlohmann::json(value.shape);
    }
    if (!value.omittedFields_.test(NativeGameColliderOption2::kOmitted_shapes)) {
        obj["shapes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.shapes)) { a.push_back(toJson_NativeGameColliderSubShape(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGameColliderOption2::kOmitted_sensor)) {
        obj["sensor"] = nlohmann::json(value.sensor);
    }
    if (!value.omittedFields_.test(NativeGameColliderOption2::kOmitted_layer)) {
        obj["layer"] = nlohmann::json(value.layer);
    }
    if (!value.omittedFields_.test(NativeGameColliderOption2::kOmitted_mask)) {
        obj["mask"] = nlohmann::json(value.mask);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameColliderOption2& value) { return toJson_NativeGameColliderOption2(value); }

NativeGameCollider fromJson_NativeGameCollider(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("shape") && val.at("shape").is_string() && val.at("shape").get_ref<const std::string&>() == "mesh")) {
            return fromJson_NativeGameColliderOption1(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("shape") && val.at("shape").is_string() && val.at("shape").get_ref<const std::string&>() == "compound")) {
            return fromJson_NativeGameColliderOption2(val);
        }
    }
    if (val.is_object()) { return fromJson_NativeGameColliderOption0(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameCollider(const NativeGameCollider& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameColliderOption0>) {
            return toJson_NativeGameColliderOption0(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameColliderOption1>) {
            return toJson_NativeGameColliderOption1(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameColliderOption2>) {
            return toJson_NativeGameColliderOption2(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameCollider& val) { return toJson_NativeGameCollider(val); }

NativeGameCharacterMotor fromJson_NativeGameCharacterMotor(const nlohmann::json& obj) {
    NativeGameCharacterMotor out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "acceleration") {
            if (val.is_number()) {
                out.acceleration = val.get<double>();
            }
        }
        else if (key == "braking") {
            if (val.is_number()) {
                out.braking = val.get<double>();
            }
        }
        else if (key == "airControl") {
            if (val.is_number()) {
                out.airControl = val.get<double>();
            }
        }
        else if (key == "maxSlopeDegrees") {
            if (val.is_number()) {
                out.maxSlopeDegrees = val.get<double>();
            }
        }
        else if (key == "inheritPlatformVelocity") {
            if (val.is_boolean()) {
                out.inheritPlatformVelocity = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameCharacterMotor(const NativeGameCharacterMotor& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.acceleration.has_value()) {
        obj["acceleration"] = nlohmann::json(*value.acceleration);
    }
    if (value.braking.has_value()) {
        obj["braking"] = nlohmann::json(*value.braking);
    }
    if (value.airControl.has_value()) {
        obj["airControl"] = nlohmann::json(*value.airControl);
    }
    if (value.maxSlopeDegrees.has_value()) {
        obj["maxSlopeDegrees"] = nlohmann::json(*value.maxSlopeDegrees);
    }
    if (value.inheritPlatformVelocity.has_value()) {
        obj["inheritPlatformVelocity"] = nlohmann::json(*value.inheritPlatformVelocity);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameCharacterMotor& value) { return toJson_NativeGameCharacterMotor(value); }

NativeGameCharacter fromJson_NativeGameCharacter(const nlohmann::json& obj) {
    NativeGameCharacter out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "speed") {
            if (val.is_number()) {
                out.speed = val.get<double>();
                out.omittedFields_.reset(NativeGameCharacter::kOmitted_speed);
            }
        }
        else if (key == "jumpSpeed") {
            if (val.is_number()) {
                out.jumpSpeed = val.get<double>();
                out.omittedFields_.reset(NativeGameCharacter::kOmitted_jumpSpeed);
            }
        }
        else if (key == "maxSlopeDegrees") {
            if (val.is_number()) {
                out.maxSlopeDegrees = val.get<double>();
                out.omittedFields_.reset(NativeGameCharacter::kOmitted_maxSlopeDegrees);
            }
        }
        else if (key == "stepHeight") {
            if (val.is_number()) {
                out.stepHeight = val.get<double>();
                out.omittedFields_.reset(NativeGameCharacter::kOmitted_stepHeight);
            }
        }
        else if (key == "motor") {
            if (val.is_object()) {
                out.motor = fromJson_NativeGameCharacterMotor(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameCharacter(const NativeGameCharacter& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameCharacter::kOmitted_speed)) {
        obj["speed"] = nlohmann::json(value.speed);
    }
    if (!value.omittedFields_.test(NativeGameCharacter::kOmitted_jumpSpeed)) {
        obj["jumpSpeed"] = nlohmann::json(value.jumpSpeed);
    }
    if (!value.omittedFields_.test(NativeGameCharacter::kOmitted_maxSlopeDegrees)) {
        obj["maxSlopeDegrees"] = nlohmann::json(value.maxSlopeDegrees);
    }
    if (!value.omittedFields_.test(NativeGameCharacter::kOmitted_stepHeight)) {
        obj["stepHeight"] = nlohmann::json(value.stepHeight);
    }
    if (value.motor.has_value()) {
        obj["motor"] = toJson_NativeGameCharacterMotor(*value.motor);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameCharacter& value) { return toJson_NativeGameCharacter(value); }

NativeGameGameplay fromJson_NativeGameGameplay(const nlohmann::json& obj) {
    NativeGameGameplay out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "health") {
            if (val.is_number()) {
                out.health = val.get<double>();
                out.omittedFields_.reset(NativeGameGameplay::kOmitted_health);
            }
        }
        else if (key == "scoreValue") {
            if (val.is_number()) {
                out.scoreValue = val.get<double>();
                out.omittedFields_.reset(NativeGameGameplay::kOmitted_scoreValue);
            }
        }
        else if (key == "collectible") {
            if (val.is_boolean()) {
                out.collectible = val.get<bool>();
                out.omittedFields_.reset(NativeGameGameplay::kOmitted_collectible);
            }
        }
        else if (key == "lifetimeTicks") {
            if (val.is_number()) {
                out.lifetimeTicks = detail::toInt64(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameGameplay(const NativeGameGameplay& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameGameplay::kOmitted_health)) {
        obj["health"] = nlohmann::json(value.health);
    }
    if (!value.omittedFields_.test(NativeGameGameplay::kOmitted_scoreValue)) {
        obj["scoreValue"] = nlohmann::json(value.scoreValue);
    }
    if (!value.omittedFields_.test(NativeGameGameplay::kOmitted_collectible)) {
        obj["collectible"] = nlohmann::json(value.collectible);
    }
    if (value.lifetimeTicks.has_value()) {
        obj["lifetimeTicks"] = nlohmann::json(*value.lifetimeTicks);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameGameplay& value) { return toJson_NativeGameGameplay(value); }

NativeGameMaterial3D fromJson_NativeGameMaterial3D(const nlohmann::json& obj) {
    NativeGameMaterial3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(NativeGameMaterial3D::kOmitted_color);
            }
        }
        else if (key == "metalness") {
            if (val.is_number()) {
                out.metalness = val.get<double>();
                out.omittedFields_.reset(NativeGameMaterial3D::kOmitted_metalness);
            }
        }
        else if (key == "roughness") {
            if (val.is_number()) {
                out.roughness = val.get<double>();
                out.omittedFields_.reset(NativeGameMaterial3D::kOmitted_roughness);
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
                out.omittedFields_.reset(NativeGameMaterial3D::kOmitted_opacity);
            }
        }
        else if (key == "emissive") {
            if (val.is_string()) {
                out.emissive = val.get<std::string>();
            }
        }
        else if (key == "alphaMode") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameMaterial3DAlphaMode(val.get_ref<const std::string&>())) {
                    out.alphaMode = *parsed;
                    out.omittedFields_.reset(NativeGameMaterial3D::kOmitted_alphaMode);
                }
            }
        }
        else if (key == "alphaCutoff") {
            if (val.is_number()) {
                out.alphaCutoff = val.get<double>();
                out.omittedFields_.reset(NativeGameMaterial3D::kOmitted_alphaCutoff);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameMaterial3D(const NativeGameMaterial3D& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameMaterial3D::kOmitted_color)) {
        obj["color"] = nlohmann::json(value.color);
    }
    if (!value.omittedFields_.test(NativeGameMaterial3D::kOmitted_metalness)) {
        obj["metalness"] = nlohmann::json(value.metalness);
    }
    if (!value.omittedFields_.test(NativeGameMaterial3D::kOmitted_roughness)) {
        obj["roughness"] = nlohmann::json(value.roughness);
    }
    if (!value.omittedFields_.test(NativeGameMaterial3D::kOmitted_opacity)) {
        obj["opacity"] = nlohmann::json(value.opacity);
    }
    if (value.emissive.has_value()) {
        obj["emissive"] = nlohmann::json(*value.emissive);
    }
    if (!value.omittedFields_.test(NativeGameMaterial3D::kOmitted_alphaMode)) {
        obj["alphaMode"] = nlohmann::json(std::string(toJsonString(value.alphaMode)));
    }
    if (!value.omittedFields_.test(NativeGameMaterial3D::kOmitted_alphaCutoff)) {
        obj["alphaCutoff"] = nlohmann::json(value.alphaCutoff);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameMaterial3D& value) { return toJson_NativeGameMaterial3D(value); }

NativeGameVisualPrimitive fromJson_NativeGameVisualPrimitive(const nlohmann::json& obj) {
    NativeGameVisualPrimitive out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameVisualPrimitive::kOmitted_kind);
            }
        }
        else if (key == "shape") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameVisualPrimitiveShape(val.get_ref<const std::string&>())) {
                    out.shape = *parsed;
                    out.omittedFields_.reset(NativeGameVisualPrimitive::kOmitted_shape);
                }
            }
        }
        else if (key == "color") {
            if ((val.is_array() && val.size() == 4)) {
                out.color = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(NativeGameVisualPrimitive::kOmitted_color);
            }
        }
        else if (key == "size") {
            if ((val.is_array() && val.size() == 3)) {
                out.size = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameVisualPrimitive::kOmitted_size);
            }
        }
        else if (key == "material") {
            if (val.is_object()) {
                out.material = fromJson_NativeGameMaterial3D(val);
            }
        }
        else if (key == "castShadow") {
            if (val.is_boolean()) {
                out.castShadow = val.get<bool>();
            }
        }
        else if (key == "receiveShadow") {
            if (val.is_boolean()) {
                out.receiveShadow = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameVisualPrimitive(const NativeGameVisualPrimitive& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameVisualPrimitive::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameVisualPrimitive::kOmitted_shape)) {
        obj["shape"] = nlohmann::json(std::string(toJsonString(value.shape)));
    }
    if (!value.omittedFields_.test(NativeGameVisualPrimitive::kOmitted_color)) {
        obj["color"] = [&]() { const auto& tup = (value.color); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameVisualPrimitive::kOmitted_size)) {
        obj["size"] = [&]() { const auto& tup = (value.size); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (value.material.has_value()) {
        obj["material"] = toJson_NativeGameMaterial3D(*value.material);
    }
    if (value.castShadow.has_value()) {
        obj["castShadow"] = nlohmann::json(*value.castShadow);
    }
    if (value.receiveShadow.has_value()) {
        obj["receiveShadow"] = nlohmann::json(*value.receiveShadow);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameVisualPrimitive& value) { return toJson_NativeGameVisualPrimitive(value); }

NativeGameVisualModel fromJson_NativeGameVisualModel(const nlohmann::json& obj) {
    NativeGameVisualModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameVisualModel::kOmitted_kind);
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameVisualModel::kOmitted_assetId);
            }
        }
        else if (key == "cameraRelative") {
            if (val.is_boolean()) {
                out.cameraRelative = val.get<bool>();
            }
        }
        else if (key == "castShadow") {
            if (val.is_boolean()) {
                out.castShadow = val.get<bool>();
            }
        }
        else if (key == "receiveShadow") {
            if (val.is_boolean()) {
                out.receiveShadow = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameVisualModel(const NativeGameVisualModel& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameVisualModel::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameVisualModel::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (value.cameraRelative.has_value()) {
        obj["cameraRelative"] = nlohmann::json(*value.cameraRelative);
    }
    if (value.castShadow.has_value()) {
        obj["castShadow"] = nlohmann::json(*value.castShadow);
    }
    if (value.receiveShadow.has_value()) {
        obj["receiveShadow"] = nlohmann::json(*value.receiveShadow);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameVisualModel& value) { return toJson_NativeGameVisualModel(value); }

NativeGameVisual fromJson_NativeGameVisual(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "primitive") {
                return fromJson_NativeGameVisualPrimitive(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "model") {
                return fromJson_NativeGameVisualModel(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameVisual(const NativeGameVisual& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameVisualPrimitive>) {
            return toJson_NativeGameVisualPrimitive(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameVisualModel>) {
            return toJson_NativeGameVisualModel(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameVisual& val) { return toJson_NativeGameVisual(val); }

NativeGameCamera3DProjection fromJson_NativeGameCamera3DProjection(const nlohmann::json& obj) {
    NativeGameCamera3DProjection out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameCamera3DProjection::kOmitted_kind);
            }
        }
        else if (key == "fov") {
            if (val.is_number()) {
                out.fov = val.get<double>();
                out.omittedFields_.reset(NativeGameCamera3DProjection::kOmitted_fov);
            }
        }
        else if (key == "near") {
            if (val.is_number()) {
                out.near = val.get<double>();
                out.omittedFields_.reset(NativeGameCamera3DProjection::kOmitted_near);
            }
        }
        else if (key == "far") {
            if (val.is_number()) {
                out.far = val.get<double>();
                out.omittedFields_.reset(NativeGameCamera3DProjection::kOmitted_far);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameCamera3DProjection(const NativeGameCamera3DProjection& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameCamera3DProjection::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameCamera3DProjection::kOmitted_fov)) {
        obj["fov"] = nlohmann::json(value.fov);
    }
    if (!value.omittedFields_.test(NativeGameCamera3DProjection::kOmitted_near)) {
        obj["near"] = nlohmann::json(value.near);
    }
    if (!value.omittedFields_.test(NativeGameCamera3DProjection::kOmitted_far)) {
        obj["far"] = nlohmann::json(value.far);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameCamera3DProjection& value) { return toJson_NativeGameCamera3DProjection(value); }

NativeGameCamera3DBehavior fromJson_NativeGameCamera3DBehavior(const nlohmann::json& obj) {
    NativeGameCamera3DBehavior out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameCamera3DBehavior::kOmitted_kind);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameCamera3DBehavior(const NativeGameCamera3DBehavior& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameCamera3DBehavior::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameCamera3DBehavior& value) { return toJson_NativeGameCamera3DBehavior(value); }

NativeGameCamera3D fromJson_NativeGameCamera3D(const nlohmann::json& obj) {
    NativeGameCamera3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "projection") {
            if (val.is_object()) {
                out.projection = fromJson_NativeGameCamera3DProjection(val);
                out.omittedFields_.reset(NativeGameCamera3D::kOmitted_projection);
            }
        }
        else if (key == "behavior") {
            if (val.is_object()) {
                out.behavior = fromJson_NativeGameCamera3DBehavior(val);
                out.omittedFields_.reset(NativeGameCamera3D::kOmitted_behavior);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameCamera3D(const NativeGameCamera3D& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameCamera3D::kOmitted_projection)) {
        obj["projection"] = toJson_NativeGameCamera3DProjection(value.projection);
    }
    if (!value.omittedFields_.test(NativeGameCamera3D::kOmitted_behavior)) {
        obj["behavior"] = toJson_NativeGameCamera3DBehavior(value.behavior);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameCamera3D& value) { return toJson_NativeGameCamera3D(value); }

NativeGameAnimator3D fromJson_NativeGameAnimator3D(const nlohmann::json& obj) {
    NativeGameAnimator3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "clips") {
            if (val.is_object()) {
                out.clips = [&]() { std::map<std::string, std::string> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv.get<std::string>()); } return m; }();
                out.omittedFields_.reset(NativeGameAnimator3D::kOmitted_clips);
            }
        }
        else if (key == "initialClip") {
            if (val.is_string()) {
                out.initialClip = val.get<std::string>();
                out.omittedFields_.reset(NativeGameAnimator3D::kOmitted_initialClip);
            }
        }
        else if (key == "playbackRate") {
            if (val.is_number()) {
                out.playbackRate = val.get<double>();
                out.omittedFields_.reset(NativeGameAnimator3D::kOmitted_playbackRate);
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(NativeGameAnimator3D::kOmitted_loop);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameAnimator3D(const NativeGameAnimator3D& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameAnimator3D::kOmitted_clips)) {
        obj["clips"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.clips)) { o[mk] = nlohmann::json(mv); } return o; }();
    }
    if (!value.omittedFields_.test(NativeGameAnimator3D::kOmitted_initialClip)) {
        obj["initialClip"] = nlohmann::json(value.initialClip);
    }
    if (!value.omittedFields_.test(NativeGameAnimator3D::kOmitted_playbackRate)) {
        obj["playbackRate"] = nlohmann::json(value.playbackRate);
    }
    if (!value.omittedFields_.test(NativeGameAnimator3D::kOmitted_loop)) {
        obj["loop"] = nlohmann::json(value.loop);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameAnimator3D& value) { return toJson_NativeGameAnimator3D(value); }

NativeGameLight3DDirectional fromJson_NativeGameLight3DDirectional(const nlohmann::json& obj) {
    NativeGameLight3DDirectional out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameLight3DDirectional::kOmitted_kind);
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(NativeGameLight3DDirectional::kOmitted_color);
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(NativeGameLight3DDirectional::kOmitted_intensity);
            }
        }
        else if (key == "castShadow") {
            if (val.is_boolean()) {
                out.castShadow = val.get<bool>();
                out.omittedFields_.reset(NativeGameLight3DDirectional::kOmitted_castShadow);
            }
        }
        else if (key == "shadowBias") {
            if (val.is_number()) {
                out.shadowBias = val.get<double>();
            }
        }
        else if (key == "shadowNormalBias") {
            if (val.is_number()) {
                out.shadowNormalBias = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameLight3DDirectional(const NativeGameLight3DDirectional& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameLight3DDirectional::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameLight3DDirectional::kOmitted_color)) {
        obj["color"] = nlohmann::json(value.color);
    }
    if (!value.omittedFields_.test(NativeGameLight3DDirectional::kOmitted_intensity)) {
        obj["intensity"] = nlohmann::json(value.intensity);
    }
    if (!value.omittedFields_.test(NativeGameLight3DDirectional::kOmitted_castShadow)) {
        obj["castShadow"] = nlohmann::json(value.castShadow);
    }
    if (value.shadowBias.has_value()) {
        obj["shadowBias"] = nlohmann::json(*value.shadowBias);
    }
    if (value.shadowNormalBias.has_value()) {
        obj["shadowNormalBias"] = nlohmann::json(*value.shadowNormalBias);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameLight3DDirectional& value) { return toJson_NativeGameLight3DDirectional(value); }

NativeGameLight3DPoint fromJson_NativeGameLight3DPoint(const nlohmann::json& obj) {
    NativeGameLight3DPoint out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameLight3DPoint::kOmitted_kind);
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(NativeGameLight3DPoint::kOmitted_color);
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(NativeGameLight3DPoint::kOmitted_intensity);
            }
        }
        else if (key == "range") {
            if (val.is_number()) {
                out.range = val.get<double>();
                out.omittedFields_.reset(NativeGameLight3DPoint::kOmitted_range);
            }
        }
        else if (key == "decay") {
            if (val.is_number()) {
                out.decay = val.get<double>();
                out.omittedFields_.reset(NativeGameLight3DPoint::kOmitted_decay);
            }
        }
        else if (key == "castShadow") {
            if (val.is_boolean()) {
                out.castShadow = val.get<bool>();
            }
        }
        else if (key == "shadowBias") {
            if (val.is_number()) {
                out.shadowBias = val.get<double>();
            }
        }
        else if (key == "shadowNormalBias") {
            if (val.is_number()) {
                out.shadowNormalBias = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameLight3DPoint(const NativeGameLight3DPoint& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameLight3DPoint::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameLight3DPoint::kOmitted_color)) {
        obj["color"] = nlohmann::json(value.color);
    }
    if (!value.omittedFields_.test(NativeGameLight3DPoint::kOmitted_intensity)) {
        obj["intensity"] = nlohmann::json(value.intensity);
    }
    if (!value.omittedFields_.test(NativeGameLight3DPoint::kOmitted_range)) {
        obj["range"] = nlohmann::json(value.range);
    }
    if (!value.omittedFields_.test(NativeGameLight3DPoint::kOmitted_decay)) {
        obj["decay"] = nlohmann::json(value.decay);
    }
    if (value.castShadow.has_value()) {
        obj["castShadow"] = nlohmann::json(*value.castShadow);
    }
    if (value.shadowBias.has_value()) {
        obj["shadowBias"] = nlohmann::json(*value.shadowBias);
    }
    if (value.shadowNormalBias.has_value()) {
        obj["shadowNormalBias"] = nlohmann::json(*value.shadowNormalBias);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameLight3DPoint& value) { return toJson_NativeGameLight3DPoint(value); }

NativeGameLight3D fromJson_NativeGameLight3D(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "directional") {
                return fromJson_NativeGameLight3DDirectional(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "point") {
                return fromJson_NativeGameLight3DPoint(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameLight3D(const NativeGameLight3D& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameLight3DDirectional>) {
            return toJson_NativeGameLight3DDirectional(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameLight3DPoint>) {
            return toJson_NativeGameLight3DPoint(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameLight3D& val) { return toJson_NativeGameLight3D(val); }

NativeGameDecal3DSize fromJson_NativeGameDecal3DSize(const nlohmann::json& obj) {
    NativeGameDecal3DSize out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeGameDecal3DSize::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeGameDecal3DSize::kOmitted_y);
            }
        }
        else if (key == "z") {
            if (val.is_number()) {
                out.z = val.get<double>();
                out.omittedFields_.reset(NativeGameDecal3DSize::kOmitted_z);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameDecal3DSize(const NativeGameDecal3DSize& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameDecal3DSize::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGameDecal3DSize::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    if (!value.omittedFields_.test(NativeGameDecal3DSize::kOmitted_z)) {
        obj["z"] = nlohmann::json(value.z);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameDecal3DSize& value) { return toJson_NativeGameDecal3DSize(value); }

NativeGameDecal3D fromJson_NativeGameDecal3D(const nlohmann::json& obj) {
    NativeGameDecal3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameDecal3D::kOmitted_assetId);
            }
        }
        else if (key == "receiverId") {
            if (val.is_string()) {
                out.receiverId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameDecal3D::kOmitted_receiverId);
            }
        }
        else if (key == "size") {
            if (val.is_object()) {
                out.size = fromJson_NativeGameDecal3DSize(val);
                out.omittedFields_.reset(NativeGameDecal3D::kOmitted_size);
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
                out.omittedFields_.reset(NativeGameDecal3D::kOmitted_opacity);
            }
        }
        else if (key == "renderOrder") {
            if (val.is_number()) {
                out.renderOrder = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameDecal3D::kOmitted_renderOrder);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameDecal3D(const NativeGameDecal3D& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameDecal3D::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (!value.omittedFields_.test(NativeGameDecal3D::kOmitted_receiverId)) {
        obj["receiverId"] = nlohmann::json(value.receiverId);
    }
    if (!value.omittedFields_.test(NativeGameDecal3D::kOmitted_size)) {
        obj["size"] = toJson_NativeGameDecal3DSize(value.size);
    }
    if (!value.omittedFields_.test(NativeGameDecal3D::kOmitted_opacity)) {
        obj["opacity"] = nlohmann::json(value.opacity);
    }
    if (!value.omittedFields_.test(NativeGameDecal3D::kOmitted_renderOrder)) {
        obj["renderOrder"] = nlohmann::json(value.renderOrder);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameDecal3D& value) { return toJson_NativeGameDecal3D(value); }

NativeGameParticleEmitterBurstsItem fromJson_NativeGameParticleEmitterBurstsItem(const nlohmann::json& obj) {
    NativeGameParticleEmitterBurstsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "time") {
            if (val.is_number()) {
                out.time = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterBurstsItem::kOmitted_time);
            }
        }
        else if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameParticleEmitterBurstsItem::kOmitted_count);
            }
        }
        else if (key == "cycles") {
            if (val.is_number()) {
                out.cycles = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameParticleEmitterBurstsItem::kOmitted_cycles);
            }
        }
        else if (key == "interval") {
            if (val.is_number()) {
                out.interval = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterBurstsItem::kOmitted_interval);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterBurstsItem(const NativeGameParticleEmitterBurstsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterBurstsItem::kOmitted_time)) {
        obj["time"] = nlohmann::json(value.time);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterBurstsItem::kOmitted_count)) {
        obj["count"] = nlohmann::json(value.count);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterBurstsItem::kOmitted_cycles)) {
        obj["cycles"] = nlohmann::json(value.cycles);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterBurstsItem::kOmitted_interval)) {
        obj["interval"] = nlohmann::json(value.interval);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterBurstsItem& value) { return toJson_NativeGameParticleEmitterBurstsItem(value); }

NativeGameParticleEmitterShapePoint fromJson_NativeGameParticleEmitterShapePoint(const nlohmann::json& obj) {
    NativeGameParticleEmitterShapePoint out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleEmitterShapePoint::kOmitted_kind);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterShapePoint(const NativeGameParticleEmitterShapePoint& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterShapePoint::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterShapePoint& value) { return toJson_NativeGameParticleEmitterShapePoint(value); }

NativeGameParticleEmitterShapeSphere fromJson_NativeGameParticleEmitterShapeSphere(const nlohmann::json& obj) {
    NativeGameParticleEmitterShapeSphere out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleEmitterShapeSphere::kOmitted_kind);
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterShapeSphere::kOmitted_radius);
            }
        }
        else if (key == "fromSurface") {
            if (val.is_boolean()) {
                out.fromSurface = val.get<bool>();
                out.omittedFields_.reset(NativeGameParticleEmitterShapeSphere::kOmitted_fromSurface);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterShapeSphere(const NativeGameParticleEmitterShapeSphere& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterShapeSphere::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterShapeSphere::kOmitted_radius)) {
        obj["radius"] = nlohmann::json(value.radius);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterShapeSphere::kOmitted_fromSurface)) {
        obj["fromSurface"] = nlohmann::json(value.fromSurface);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterShapeSphere& value) { return toJson_NativeGameParticleEmitterShapeSphere(value); }

NativeGameParticleEmitterShapeCone fromJson_NativeGameParticleEmitterShapeCone(const nlohmann::json& obj) {
    NativeGameParticleEmitterShapeCone out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleEmitterShapeCone::kOmitted_kind);
            }
        }
        else if (key == "angle") {
            if (val.is_number()) {
                out.angle = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterShapeCone::kOmitted_angle);
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterShapeCone::kOmitted_radius);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterShapeCone(const NativeGameParticleEmitterShapeCone& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterShapeCone::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterShapeCone::kOmitted_angle)) {
        obj["angle"] = nlohmann::json(value.angle);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterShapeCone::kOmitted_radius)) {
        obj["radius"] = nlohmann::json(value.radius);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterShapeCone& value) { return toJson_NativeGameParticleEmitterShapeCone(value); }

NativeGameParticleEmitterShapeBoxSize fromJson_NativeGameParticleEmitterShapeBoxSize(const nlohmann::json& obj) {
    NativeGameParticleEmitterShapeBoxSize out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterShapeBoxSize::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterShapeBoxSize::kOmitted_y);
            }
        }
        else if (key == "z") {
            if (val.is_number()) {
                out.z = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterShapeBoxSize::kOmitted_z);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterShapeBoxSize(const NativeGameParticleEmitterShapeBoxSize& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterShapeBoxSize::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterShapeBoxSize::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterShapeBoxSize::kOmitted_z)) {
        obj["z"] = nlohmann::json(value.z);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterShapeBoxSize& value) { return toJson_NativeGameParticleEmitterShapeBoxSize(value); }

NativeGameParticleEmitterShapeBox fromJson_NativeGameParticleEmitterShapeBox(const nlohmann::json& obj) {
    NativeGameParticleEmitterShapeBox out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleEmitterShapeBox::kOmitted_kind);
            }
        }
        else if (key == "size") {
            if (val.is_object()) {
                out.size = fromJson_NativeGameParticleEmitterShapeBoxSize(val);
                out.omittedFields_.reset(NativeGameParticleEmitterShapeBox::kOmitted_size);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterShapeBox(const NativeGameParticleEmitterShapeBox& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterShapeBox::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterShapeBox::kOmitted_size)) {
        obj["size"] = toJson_NativeGameParticleEmitterShapeBoxSize(value.size);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterShapeBox& value) { return toJson_NativeGameParticleEmitterShapeBox(value); }

NativeGameParticleEmitterShape fromJson_NativeGameParticleEmitterShape(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "point") {
                return fromJson_NativeGameParticleEmitterShapePoint(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "sphere") {
                return fromJson_NativeGameParticleEmitterShapeSphere(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "cone") {
                return fromJson_NativeGameParticleEmitterShapeCone(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "box") {
                return fromJson_NativeGameParticleEmitterShapeBox(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameParticleEmitterShape(const NativeGameParticleEmitterShape& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameParticleEmitterShapePoint>) {
            return toJson_NativeGameParticleEmitterShapePoint(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterShapeSphere>) {
            return toJson_NativeGameParticleEmitterShapeSphere(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterShapeCone>) {
            return toJson_NativeGameParticleEmitterShapeCone(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterShapeBox>) {
            return toJson_NativeGameParticleEmitterShapeBox(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameParticleEmitterShape& val) { return toJson_NativeGameParticleEmitterShape(val); }

NativeGameParticleEmitterLifetimeOption1 fromJson_NativeGameParticleEmitterLifetimeOption1(const nlohmann::json& obj) {
    NativeGameParticleEmitterLifetimeOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "min") {
            if (val.is_number()) {
                out.min = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterLifetimeOption1::kOmitted_min);
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterLifetimeOption1::kOmitted_max);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterLifetimeOption1(const NativeGameParticleEmitterLifetimeOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterLifetimeOption1::kOmitted_min)) {
        obj["min"] = nlohmann::json(value.min);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterLifetimeOption1::kOmitted_max)) {
        obj["max"] = nlohmann::json(value.max);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterLifetimeOption1& value) { return toJson_NativeGameParticleEmitterLifetimeOption1(value); }

NativeGameParticleEmitterLifetime fromJson_NativeGameParticleEmitterLifetime(const nlohmann::json& val) {
    if (val.is_number()) { return val.get<double>(); }
    if (val.is_object()) { return fromJson_NativeGameParticleEmitterLifetimeOption1(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameParticleEmitterLifetime(const NativeGameParticleEmitterLifetime& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterLifetimeOption1>) {
            return toJson_NativeGameParticleEmitterLifetimeOption1(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameParticleEmitterLifetime& val) { return toJson_NativeGameParticleEmitterLifetime(val); }

NativeGameParticleEmitterSpeedOption1 fromJson_NativeGameParticleEmitterSpeedOption1(const nlohmann::json& obj) {
    NativeGameParticleEmitterSpeedOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "min") {
            if (val.is_number()) {
                out.min = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterSpeedOption1::kOmitted_min);
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterSpeedOption1::kOmitted_max);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterSpeedOption1(const NativeGameParticleEmitterSpeedOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterSpeedOption1::kOmitted_min)) {
        obj["min"] = nlohmann::json(value.min);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterSpeedOption1::kOmitted_max)) {
        obj["max"] = nlohmann::json(value.max);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterSpeedOption1& value) { return toJson_NativeGameParticleEmitterSpeedOption1(value); }

NativeGameParticleEmitterSpeed fromJson_NativeGameParticleEmitterSpeed(const nlohmann::json& val) {
    if (val.is_number()) { return val.get<double>(); }
    if (val.is_object()) { return fromJson_NativeGameParticleEmitterSpeedOption1(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameParticleEmitterSpeed(const NativeGameParticleEmitterSpeed& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterSpeedOption1>) {
            return toJson_NativeGameParticleEmitterSpeedOption1(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameParticleEmitterSpeed& val) { return toJson_NativeGameParticleEmitterSpeed(val); }

NativeGameParticleEmitterSizeOption1 fromJson_NativeGameParticleEmitterSizeOption1(const nlohmann::json& obj) {
    NativeGameParticleEmitterSizeOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "min") {
            if (val.is_number()) {
                out.min = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterSizeOption1::kOmitted_min);
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterSizeOption1::kOmitted_max);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterSizeOption1(const NativeGameParticleEmitterSizeOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterSizeOption1::kOmitted_min)) {
        obj["min"] = nlohmann::json(value.min);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterSizeOption1::kOmitted_max)) {
        obj["max"] = nlohmann::json(value.max);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterSizeOption1& value) { return toJson_NativeGameParticleEmitterSizeOption1(value); }

NativeGameParticleEmitterSize fromJson_NativeGameParticleEmitterSize(const nlohmann::json& val) {
    if (val.is_number()) { return val.get<double>(); }
    if (val.is_object()) { return fromJson_NativeGameParticleEmitterSizeOption1(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameParticleEmitterSize(const NativeGameParticleEmitterSize& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterSizeOption1>) {
            return toJson_NativeGameParticleEmitterSizeOption1(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameParticleEmitterSize& val) { return toJson_NativeGameParticleEmitterSize(val); }

NativeGameParticleEmitterRotationOption1 fromJson_NativeGameParticleEmitterRotationOption1(const nlohmann::json& obj) {
    NativeGameParticleEmitterRotationOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "min") {
            if (val.is_number()) {
                out.min = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterRotationOption1::kOmitted_min);
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterRotationOption1::kOmitted_max);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterRotationOption1(const NativeGameParticleEmitterRotationOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterRotationOption1::kOmitted_min)) {
        obj["min"] = nlohmann::json(value.min);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterRotationOption1::kOmitted_max)) {
        obj["max"] = nlohmann::json(value.max);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterRotationOption1& value) { return toJson_NativeGameParticleEmitterRotationOption1(value); }

NativeGameParticleEmitterRotation fromJson_NativeGameParticleEmitterRotation(const nlohmann::json& val) {
    if (val.is_number()) { return val.get<double>(); }
    if (val.is_object()) { return fromJson_NativeGameParticleEmitterRotationOption1(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameParticleEmitterRotation(const NativeGameParticleEmitterRotation& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterRotationOption1>) {
            return toJson_NativeGameParticleEmitterRotationOption1(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameParticleEmitterRotation& val) { return toJson_NativeGameParticleEmitterRotation(val); }

NativeGameParticleEmitterSizeOverLifetimeItem fromJson_NativeGameParticleEmitterSizeOverLifetimeItem(const nlohmann::json& obj) {
    NativeGameParticleEmitterSizeOverLifetimeItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "t") {
            if (val.is_number()) {
                out.t = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterSizeOverLifetimeItem::kOmitted_t);
            }
        }
        else if (key == "value") {
            if (val.is_number()) {
                out.value = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterSizeOverLifetimeItem::kOmitted_value);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterSizeOverLifetimeItem(const NativeGameParticleEmitterSizeOverLifetimeItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterSizeOverLifetimeItem::kOmitted_t)) {
        obj["t"] = nlohmann::json(value.t);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterSizeOverLifetimeItem::kOmitted_value)) {
        obj["value"] = nlohmann::json(value.value);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterSizeOverLifetimeItem& value) { return toJson_NativeGameParticleEmitterSizeOverLifetimeItem(value); }

NativeGameParticleEmitterOpacityOverLifetimeItem fromJson_NativeGameParticleEmitterOpacityOverLifetimeItem(const nlohmann::json& obj) {
    NativeGameParticleEmitterOpacityOverLifetimeItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "t") {
            if (val.is_number()) {
                out.t = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterOpacityOverLifetimeItem::kOmitted_t);
            }
        }
        else if (key == "value") {
            if (val.is_number()) {
                out.value = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterOpacityOverLifetimeItem::kOmitted_value);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterOpacityOverLifetimeItem(const NativeGameParticleEmitterOpacityOverLifetimeItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterOpacityOverLifetimeItem::kOmitted_t)) {
        obj["t"] = nlohmann::json(value.t);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterOpacityOverLifetimeItem::kOmitted_value)) {
        obj["value"] = nlohmann::json(value.value);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterOpacityOverLifetimeItem& value) { return toJson_NativeGameParticleEmitterOpacityOverLifetimeItem(value); }

NativeGameParticleEmitterColorOverLifetimeItem fromJson_NativeGameParticleEmitterColorOverLifetimeItem(const nlohmann::json& obj) {
    NativeGameParticleEmitterColorOverLifetimeItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "t") {
            if (val.is_number()) {
                out.t = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterColorOverLifetimeItem::kOmitted_t);
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleEmitterColorOverLifetimeItem::kOmitted_color);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterColorOverLifetimeItem(const NativeGameParticleEmitterColorOverLifetimeItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterColorOverLifetimeItem::kOmitted_t)) {
        obj["t"] = nlohmann::json(value.t);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterColorOverLifetimeItem::kOmitted_color)) {
        obj["color"] = nlohmann::json(value.color);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterColorOverLifetimeItem& value) { return toJson_NativeGameParticleEmitterColorOverLifetimeItem(value); }

NativeGameParticleEmitterGravity fromJson_NativeGameParticleEmitterGravity(const nlohmann::json& obj) {
    NativeGameParticleEmitterGravity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterGravity::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterGravity::kOmitted_y);
            }
        }
        else if (key == "z") {
            if (val.is_number()) {
                out.z = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitterGravity::kOmitted_z);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitterGravity(const NativeGameParticleEmitterGravity& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitterGravity::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterGravity::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitterGravity::kOmitted_z)) {
        obj["z"] = nlohmann::json(value.z);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitterGravity& value) { return toJson_NativeGameParticleEmitterGravity(value); }

NativeGameParticleRenderBillboard fromJson_NativeGameParticleRenderBillboard(const nlohmann::json& obj) {
    NativeGameParticleRenderBillboard out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleRenderBillboard::kOmitted_kind);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleRenderBillboard(const NativeGameParticleRenderBillboard& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleRenderBillboard::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleRenderBillboard& value) { return toJson_NativeGameParticleRenderBillboard(value); }

NativeGameParticleRenderStretched fromJson_NativeGameParticleRenderStretched(const nlohmann::json& obj) {
    NativeGameParticleRenderStretched out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleRenderStretched::kOmitted_kind);
            }
        }
        else if (key == "length") {
            if (val.is_number()) {
                out.length = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleRenderStretched::kOmitted_length);
            }
        }
        else if (key == "speedScale") {
            if (val.is_number()) {
                out.speedScale = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleRenderStretched::kOmitted_speedScale);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleRenderStretched(const NativeGameParticleRenderStretched& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleRenderStretched::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameParticleRenderStretched::kOmitted_length)) {
        obj["length"] = nlohmann::json(value.length);
    }
    if (!value.omittedFields_.test(NativeGameParticleRenderStretched::kOmitted_speedScale)) {
        obj["speedScale"] = nlohmann::json(value.speedScale);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleRenderStretched& value) { return toJson_NativeGameParticleRenderStretched(value); }

NativeGameParticleRenderMesh fromJson_NativeGameParticleRenderMesh(const nlohmann::json& obj) {
    NativeGameParticleRenderMesh out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleRenderMesh::kOmitted_kind);
            }
        }
        else if (key == "shape") {
            if (val.is_string()) {
                out.shape = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleRenderMesh::kOmitted_shape);
            }
        }
        else if (key == "align") {
            if (val.is_string()) {
                out.align = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleRenderMesh::kOmitted_align);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleRenderMesh(const NativeGameParticleRenderMesh& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleRenderMesh::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameParticleRenderMesh::kOmitted_shape)) {
        obj["shape"] = nlohmann::json(value.shape);
    }
    if (!value.omittedFields_.test(NativeGameParticleRenderMesh::kOmitted_align)) {
        obj["align"] = nlohmann::json(value.align);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleRenderMesh& value) { return toJson_NativeGameParticleRenderMesh(value); }

NativeGameParticleRender fromJson_NativeGameParticleRender(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "billboard") {
                return fromJson_NativeGameParticleRenderBillboard(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "stretched") {
                return fromJson_NativeGameParticleRenderStretched(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "mesh") {
                return fromJson_NativeGameParticleRenderMesh(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameParticleRender(const NativeGameParticleRender& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameParticleRenderBillboard>) {
            return toJson_NativeGameParticleRenderBillboard(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleRenderStretched>) {
            return toJson_NativeGameParticleRenderStretched(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleRenderMesh>) {
            return toJson_NativeGameParticleRenderMesh(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameParticleRender& val) { return toJson_NativeGameParticleRender(val); }

NativeGameParticleEmitter fromJson_NativeGameParticleEmitter(const nlohmann::json& obj) {
    NativeGameParticleEmitter out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_id);
            }
        }
        else if (key == "playOnStart") {
            if (val.is_boolean()) {
                out.playOnStart = val.get<bool>();
                out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_playOnStart);
            }
        }
        else if (key == "duration") {
            if (val.is_number()) {
                out.duration = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_duration);
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_loop);
            }
        }
        else if (key == "rate") {
            if (val.is_number()) {
                out.rate = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_rate);
            }
        }
        else if (key == "bursts") {
            if (val.is_array()) {
                out.bursts = [&]() { std::vector<NativeGameParticleEmitterBurstsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameParticleEmitterBurstsItem(el)); } return v; }();
                out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_bursts);
            }
        }
        else if (key == "maxParticles") {
            if (val.is_number()) {
                out.maxParticles = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_maxParticles);
            }
        }
        else if (key == "shape") {
            out.shape = fromJson_NativeGameParticleEmitterShape(val);
            out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_shape);
        }
        else if (key == "space") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameParticleEmitterSpace(val.get_ref<const std::string&>())) {
                    out.space = *parsed;
                    out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_space);
                }
            }
        }
        else if (key == "lifetime") {
            out.lifetime = fromJson_NativeGameParticleEmitterLifetime(val);
            out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_lifetime);
        }
        else if (key == "speed") {
            out.speed = fromJson_NativeGameParticleEmitterSpeed(val);
            out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_speed);
        }
        else if (key == "size") {
            out.size = fromJson_NativeGameParticleEmitterSize(val);
            out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_size);
        }
        else if (key == "rotation") {
            out.rotation = fromJson_NativeGameParticleEmitterRotation(val);
            out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_rotation);
        }
        else if (key == "angularVelocity") {
            out.angularVelocity = fromJson_NativeGameParticleEmitterRotation(val);
            out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_angularVelocity);
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_color);
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_opacity);
            }
        }
        else if (key == "sizeOverLifetime") {
            if (val.is_array()) {
                out.sizeOverLifetime = [&]() { std::vector<NativeGameParticleEmitterSizeOverLifetimeItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameParticleEmitterSizeOverLifetimeItem(el)); } return v; }();
            }
        }
        else if (key == "opacityOverLifetime") {
            if (val.is_array()) {
                out.opacityOverLifetime = [&]() { std::vector<NativeGameParticleEmitterOpacityOverLifetimeItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameParticleEmitterOpacityOverLifetimeItem(el)); } return v; }();
            }
        }
        else if (key == "colorOverLifetime") {
            if (val.is_array()) {
                out.colorOverLifetime = [&]() { std::vector<NativeGameParticleEmitterColorOverLifetimeItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameParticleEmitterColorOverLifetimeItem(el)); } return v; }();
            }
        }
        else if (key == "gravity") {
            if (val.is_object()) {
                out.gravity = fromJson_NativeGameParticleEmitterGravity(val);
                out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_gravity);
            }
        }
        else if (key == "drag") {
            if (val.is_number()) {
                out.drag = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleEmitter::kOmitted_drag);
            }
        }
        else if (key == "blend") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameParticleEmitterBlend(val.get_ref<const std::string&>())) {
                    out.blend = *parsed;
                }
            }
        }
        else if (key == "unlit") {
            if (val.is_boolean()) {
                out.unlit = val.get<bool>();
            }
        }
        else if (key == "render") {
            out.render = fromJson_NativeGameParticleRender(val);
        }
        else if (key == "softness") {
            if (val.is_number()) {
                out.softness = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleEmitter(const NativeGameParticleEmitter& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_playOnStart)) {
        obj["playOnStart"] = nlohmann::json(value.playOnStart);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_duration)) {
        obj["duration"] = nlohmann::json(value.duration);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_loop)) {
        obj["loop"] = nlohmann::json(value.loop);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_rate)) {
        obj["rate"] = nlohmann::json(value.rate);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_bursts)) {
        obj["bursts"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.bursts)) { a.push_back(toJson_NativeGameParticleEmitterBurstsItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_maxParticles)) {
        obj["maxParticles"] = nlohmann::json(value.maxParticles);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_shape)) {
        obj["shape"] = toJson_NativeGameParticleEmitterShape(value.shape);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_space)) {
        obj["space"] = nlohmann::json(std::string(toJsonString(value.space)));
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_lifetime)) {
        obj["lifetime"] = toJson_NativeGameParticleEmitterLifetime(value.lifetime);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_speed)) {
        obj["speed"] = toJson_NativeGameParticleEmitterSpeed(value.speed);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_size)) {
        obj["size"] = toJson_NativeGameParticleEmitterSize(value.size);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_rotation)) {
        obj["rotation"] = toJson_NativeGameParticleEmitterRotation(value.rotation);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_angularVelocity)) {
        obj["angularVelocity"] = toJson_NativeGameParticleEmitterRotation(value.angularVelocity);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_color)) {
        obj["color"] = nlohmann::json(value.color);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_opacity)) {
        obj["opacity"] = nlohmann::json(value.opacity);
    }
    if (value.sizeOverLifetime.has_value()) {
        obj["sizeOverLifetime"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.sizeOverLifetime)) { a.push_back(toJson_NativeGameParticleEmitterSizeOverLifetimeItem(el)); } return a; }();
    }
    if (value.opacityOverLifetime.has_value()) {
        obj["opacityOverLifetime"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.opacityOverLifetime)) { a.push_back(toJson_NativeGameParticleEmitterOpacityOverLifetimeItem(el)); } return a; }();
    }
    if (value.colorOverLifetime.has_value()) {
        obj["colorOverLifetime"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.colorOverLifetime)) { a.push_back(toJson_NativeGameParticleEmitterColorOverLifetimeItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_gravity)) {
        obj["gravity"] = toJson_NativeGameParticleEmitterGravity(value.gravity);
    }
    if (!value.omittedFields_.test(NativeGameParticleEmitter::kOmitted_drag)) {
        obj["drag"] = nlohmann::json(value.drag);
    }
    if (value.blend.has_value()) {
        obj["blend"] = nlohmann::json(std::string(toJsonString(*value.blend)));
    }
    if (value.unlit.has_value()) {
        obj["unlit"] = nlohmann::json(*value.unlit);
    }
    if (value.render.has_value()) {
        obj["render"] = toJson_NativeGameParticleRender(*value.render);
    }
    if (value.softness.has_value()) {
        obj["softness"] = nlohmann::json(*value.softness);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleEmitter& value) { return toJson_NativeGameParticleEmitter(value); }

NativeGameParticles fromJson_NativeGameParticles(const nlohmann::json& obj) {
    NativeGameParticles out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "emitters") {
            if (val.is_array()) {
                out.emitters = [&]() { std::vector<NativeGameParticleEmitter> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameParticleEmitter(el)); } return v; }();
                out.omittedFields_.reset(NativeGameParticles::kOmitted_emitters);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticles(const NativeGameParticles& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticles::kOmitted_emitters)) {
        obj["emitters"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.emitters)) { a.push_back(toJson_NativeGameParticleEmitter(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticles& value) { return toJson_NativeGameParticles(value); }

NativeGamePlayerSpawn fromJson_NativeGamePlayerSpawn(const nlohmann::json& obj) {
    NativeGamePlayerSpawn out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "slot") {
            if (val.is_number()) {
                out.slot = detail::toInt64(val);
                out.omittedFields_.reset(NativeGamePlayerSpawn::kOmitted_slot);
            }
        }
        else if (key == "team") {
            if (val.is_string()) {
                out.team = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGamePlayerSpawn(const NativeGamePlayerSpawn& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGamePlayerSpawn::kOmitted_slot)) {
        obj["slot"] = nlohmann::json(value.slot);
    }
    if (value.team.has_value()) {
        obj["team"] = nlohmann::json(*value.team);
    }
    return obj;
}

nlohmann::json toJson(const NativeGamePlayerSpawn& value) { return toJson_NativeGamePlayerSpawn(value); }

NativeGameReplicationProperty fromJson_NativeGameReplicationProperty(const nlohmann::json& obj) {
    NativeGameReplicationProperty out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "key") {
            if (val.is_string()) {
                out.key = val.get<std::string>();
                out.omittedFields_.reset(NativeGameReplicationProperty::kOmitted_key);
            }
        }
        else if (key == "valueType") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameReplicationPropertyValueType(val.get_ref<const std::string&>())) {
                    out.valueType = *parsed;
                    out.omittedFields_.reset(NativeGameReplicationProperty::kOmitted_valueType);
                }
            }
        }
        else if (key == "audience") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameReplicationPropertyAudience(val.get_ref<const std::string&>())) {
                    out.audience = *parsed;
                    out.omittedFields_.reset(NativeGameReplicationProperty::kOmitted_audience);
                }
            }
        }
        else if (key == "maxBytes") {
            if (val.is_number()) {
                out.maxBytes = detail::toInt64(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameReplicationProperty(const NativeGameReplicationProperty& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameReplicationProperty::kOmitted_key)) {
        obj["key"] = nlohmann::json(value.key);
    }
    if (!value.omittedFields_.test(NativeGameReplicationProperty::kOmitted_valueType)) {
        obj["valueType"] = nlohmann::json(std::string(toJsonString(value.valueType)));
    }
    if (!value.omittedFields_.test(NativeGameReplicationProperty::kOmitted_audience)) {
        obj["audience"] = nlohmann::json(std::string(toJsonString(value.audience)));
    }
    if (value.maxBytes.has_value()) {
        obj["maxBytes"] = nlohmann::json(*value.maxBytes);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameReplicationProperty& value) { return toJson_NativeGameReplicationProperty(value); }

NativeGameReplication fromJson_NativeGameReplication(const nlohmann::json& obj) {
    NativeGameReplication out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "replicated") {
            if (val.is_boolean()) {
                out.replicated = val.get<bool>();
            }
        }
        else if (key == "ownerMode") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameReplicationOwnerMode(val.get_ref<const std::string&>())) {
                    out.ownerMode = *parsed;
                }
            }
        }
        else if (key == "priority") {
            if (val.is_number()) {
                out.priority = val.get<double>();
            }
        }
        else if (key == "properties") {
            if (val.is_array()) {
                out.properties = [&]() { std::vector<NativeGameReplicationProperty> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameReplicationProperty(el)); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameReplication(const NativeGameReplication& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.replicated.has_value()) {
        obj["replicated"] = nlohmann::json(*value.replicated);
    }
    if (value.ownerMode.has_value()) {
        obj["ownerMode"] = nlohmann::json(std::string(toJsonString(*value.ownerMode)));
    }
    if (value.priority.has_value()) {
        obj["priority"] = nlohmann::json(*value.priority);
    }
    if (value.properties.has_value()) {
        obj["properties"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.properties)) { a.push_back(toJson_NativeGameReplicationProperty(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameReplication& value) { return toJson_NativeGameReplication(value); }

NativeGameEntity fromJson_NativeGameEntity(const nlohmann::json& obj) {
    NativeGameEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEntity::kOmitted_id);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEntity::kOmitted_name);
            }
        }
        else if (key == "parentId") {
            if (val.is_string()) {
                out.parentId = val.get<std::string>();
            }
        }
        else if (key == "prefabId") {
            if (val.is_string()) {
                out.prefabId = val.get<std::string>();
            }
        }
        else if (key == "prefabOverrides") {
            if (val.is_array()) {
                out.prefabOverrides = [&]() { std::vector<NativeGamePrefabOverride> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGamePrefabOverride(el)); } return v; }();
                out.omittedFields_.reset(NativeGameEntity::kOmitted_prefabOverrides);
            }
        }
        else if (key == "body") {
            if (val.is_object()) {
                out.body = fromJson_NativeGameBody(val);
            }
        }
        else if (key == "collider") {
            out.collider = fromJson_NativeGameCollider(val);
        }
        else if (key == "character") {
            if (val.is_object()) {
                out.character = fromJson_NativeGameCharacter(val);
            }
        }
        else if (key == "gameplay") {
            if (val.is_object()) {
                out.gameplay = fromJson_NativeGameGameplay(val);
            }
        }
        else if (key == "visual") {
            out.visual = fromJson_NativeGameVisual(val);
        }
        else if (key == "camera3d") {
            if (val.is_object()) {
                out.camera3d = fromJson_NativeGameCamera3D(val);
            }
        }
        else if (key == "animator3d") {
            if (val.is_object()) {
                out.animator3d = fromJson_NativeGameAnimator3D(val);
            }
        }
        else if (key == "light3d") {
            out.light3d = fromJson_NativeGameLight3D(val);
        }
        else if (key == "decal3d") {
            if (val.is_object()) {
                out.decal3d = fromJson_NativeGameDecal3D(val);
            }
        }
        else if (key == "particles") {
            if (val.is_object()) {
                out.particles = fromJson_NativeGameParticles(val);
            }
        }
        else if (key == "transform") {
            if (val.is_object()) {
                out.transform = fromJson_NativeGameTransform(val);
                out.omittedFields_.reset(NativeGameEntity::kOmitted_transform);
            }
        }
        else if (key == "playerSpawn") {
            if (val.is_object()) {
                out.playerSpawn = fromJson_NativeGamePlayerSpawn(val);
            }
        }
        else if (key == "replication") {
            if (val.is_object()) {
                out.replication = fromJson_NativeGameReplication(val);
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
                out.omittedFields_.reset(NativeGameEntity::kOmitted_props);
            }
        }
        else if (key == "assetIds") {
            if (val.is_array()) {
                out.assetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(NativeGameEntity::kOmitted_assetIds);
            }
        }
        else if (key == "behaviors") {
            if (val.is_array()) {
                out.behaviors = [&]() { std::vector<NativeGameBehavior> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameBehavior(el)); } return v; }();
                out.omittedFields_.reset(NativeGameEntity::kOmitted_behaviors);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEntity(const NativeGameEntity& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEntity::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGameEntity::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (value.parentId.has_value()) {
        obj["parentId"] = nlohmann::json(*value.parentId);
    }
    if (value.prefabId.has_value()) {
        obj["prefabId"] = nlohmann::json(*value.prefabId);
    }
    if (!value.omittedFields_.test(NativeGameEntity::kOmitted_prefabOverrides)) {
        obj["prefabOverrides"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.prefabOverrides)) { a.push_back(toJson_NativeGamePrefabOverride(el)); } return a; }();
    }
    if (value.body.has_value()) {
        obj["body"] = toJson_NativeGameBody(*value.body);
    }
    if (value.collider.has_value()) {
        obj["collider"] = toJson_NativeGameCollider(*value.collider);
    }
    if (value.character.has_value()) {
        obj["character"] = toJson_NativeGameCharacter(*value.character);
    }
    if (value.gameplay.has_value()) {
        obj["gameplay"] = toJson_NativeGameGameplay(*value.gameplay);
    }
    if (value.visual.has_value()) {
        obj["visual"] = toJson_NativeGameVisual(*value.visual);
    }
    if (value.camera3d.has_value()) {
        obj["camera3d"] = toJson_NativeGameCamera3D(*value.camera3d);
    }
    if (value.animator3d.has_value()) {
        obj["animator3d"] = toJson_NativeGameAnimator3D(*value.animator3d);
    }
    if (value.light3d.has_value()) {
        obj["light3d"] = toJson_NativeGameLight3D(*value.light3d);
    }
    if (value.decal3d.has_value()) {
        obj["decal3d"] = toJson_NativeGameDecal3D(*value.decal3d);
    }
    if (value.particles.has_value()) {
        obj["particles"] = toJson_NativeGameParticles(*value.particles);
    }
    if (!value.omittedFields_.test(NativeGameEntity::kOmitted_transform)) {
        obj["transform"] = toJson_NativeGameTransform(value.transform);
    }
    if (value.playerSpawn.has_value()) {
        obj["playerSpawn"] = toJson_NativeGamePlayerSpawn(*value.playerSpawn);
    }
    if (value.replication.has_value()) {
        obj["replication"] = toJson_NativeGameReplication(*value.replication);
    }
    if (!value.omittedFields_.test(NativeGameEntity::kOmitted_props)) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.props)) { o[mk] = toJson(mv); } return o; }();
    }
    if (!value.omittedFields_.test(NativeGameEntity::kOmitted_assetIds)) {
        obj["assetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.assetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGameEntity::kOmitted_behaviors)) {
        obj["behaviors"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.behaviors)) { a.push_back(toJson_NativeGameBehavior(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEntity& value) { return toJson_NativeGameEntity(value); }

NativeGameScene fromJson_NativeGameScene(const nlohmann::json& obj) {
    NativeGameScene out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScene::kOmitted_id);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScene::kOmitted_name);
            }
        }
        else if (key == "gravity") {
            if ((val.is_array() && val.size() == 3)) {
                out.gravity = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
            }
        }
        else if (key == "environment") {
            if (val.is_object()) {
                out.environment = fromJson_NativeGameEnvironment3D(val);
            }
        }
        else if (key == "activeCameraId") {
            if (val.is_string()) {
                out.activeCameraId = val.get<std::string>();
            }
        }
        else if (key == "joints") {
            if (val.is_array()) {
                out.joints = [&]() { std::vector<NativeGameJoint3D> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameJoint3D(el)); } return v; }();
            }
        }
        else if (key == "entities") {
            if (val.is_array()) {
                out.entities = [&]() { std::vector<NativeGameEntity> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameEntity(el)); } return v; }();
                out.omittedFields_.reset(NativeGameScene::kOmitted_entities);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScene(const NativeGameScene& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScene::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGameScene::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (value.gravity.has_value()) {
        obj["gravity"] = [&]() { const auto& tup = (*value.gravity); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (value.environment.has_value()) {
        obj["environment"] = toJson_NativeGameEnvironment3D(*value.environment);
    }
    if (value.activeCameraId.has_value()) {
        obj["activeCameraId"] = nlohmann::json(*value.activeCameraId);
    }
    if (value.joints.has_value()) {
        obj["joints"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.joints)) { a.push_back(toJson_NativeGameJoint3D(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGameScene::kOmitted_entities)) {
        obj["entities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.entities)) { a.push_back(toJson_NativeGameEntity(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScene& value) { return toJson_NativeGameScene(value); }

NativeGamePrefab fromJson_NativeGamePrefab(const nlohmann::json& obj) {
    NativeGamePrefab out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGamePrefab::kOmitted_id);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(NativeGamePrefab::kOmitted_name);
            }
        }
        else if (key == "entities") {
            if (val.is_array()) {
                out.entities = [&]() { std::vector<NativeGameEntity> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameEntity(el)); } return v; }();
                out.omittedFields_.reset(NativeGamePrefab::kOmitted_entities);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGamePrefab(const NativeGamePrefab& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGamePrefab::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGamePrefab::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(NativeGamePrefab::kOmitted_entities)) {
        obj["entities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.entities)) { a.push_back(toJson_NativeGameEntity(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGamePrefab& value) { return toJson_NativeGamePrefab(value); }

NativeGameScript fromJson_NativeGameScript(const nlohmann::json& obj) {
    NativeGameScript out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScript::kOmitted_id);
            }
        }
        else if (key == "language") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameScriptLanguage(val.get_ref<const std::string&>())) {
                    out.language = *parsed;
                    out.omittedFields_.reset(NativeGameScript::kOmitted_language);
                }
            }
        }
        else if (key == "source") {
            if (val.is_string()) {
                out.source = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScript::kOmitted_source);
            }
        }
        else if (key == "stateVersion") {
            if (val.is_number()) {
                out.stateVersion = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameScript::kOmitted_stateVersion);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScript(const NativeGameScript& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScript::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGameScript::kOmitted_language)) {
        obj["language"] = nlohmann::json(std::string(toJsonString(value.language)));
    }
    if (!value.omittedFields_.test(NativeGameScript::kOmitted_source)) {
        obj["source"] = nlohmann::json(value.source);
    }
    if (!value.omittedFields_.test(NativeGameScript::kOmitted_stateVersion)) {
        obj["stateVersion"] = nlohmann::json(value.stateVersion);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScript& value) { return toJson_NativeGameScript(value); }

NativeGameAssetImportSettings fromJson_NativeGameAssetImportSettings(const nlohmann::json& obj) {
    NativeGameAssetImportSettings out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "maxVertices") {
            if (val.is_number()) {
                out.maxVertices = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameAssetImportSettings::kOmitted_maxVertices);
            }
        }
        else if (key == "maxIndices") {
            if (val.is_number()) {
                out.maxIndices = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameAssetImportSettings::kOmitted_maxIndices);
            }
        }
        else if (key == "maxNodes") {
            if (val.is_number()) {
                out.maxNodes = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameAssetImportSettings::kOmitted_maxNodes);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameAssetImportSettings(const NativeGameAssetImportSettings& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameAssetImportSettings::kOmitted_maxVertices)) {
        obj["maxVertices"] = nlohmann::json(value.maxVertices);
    }
    if (!value.omittedFields_.test(NativeGameAssetImportSettings::kOmitted_maxIndices)) {
        obj["maxIndices"] = nlohmann::json(value.maxIndices);
    }
    if (!value.omittedFields_.test(NativeGameAssetImportSettings::kOmitted_maxNodes)) {
        obj["maxNodes"] = nlohmann::json(value.maxNodes);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameAssetImportSettings& value) { return toJson_NativeGameAssetImportSettings(value); }

NativeGameAsset fromJson_NativeGameAsset(const nlohmann::json& obj) {
    NativeGameAsset out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameAsset::kOmitted_id);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameAssetKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(NativeGameAsset::kOmitted_kind);
                }
            }
        }
        else if (key == "digest") {
            if (val.is_string()) {
                out.digest = val.get<std::string>();
                out.omittedFields_.reset(NativeGameAsset::kOmitted_digest);
            }
        }
        else if (key == "path") {
            if (val.is_string()) {
                out.path = val.get<std::string>();
                out.omittedFields_.reset(NativeGameAsset::kOmitted_path);
            }
        }
        else if (key == "size") {
            if (val.is_number()) {
                out.size = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameAsset::kOmitted_size);
            }
        }
        else if (key == "dependencies") {
            if (val.is_array()) {
                out.dependencies = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(NativeGameAsset::kOmitted_dependencies);
            }
        }
        else if (key == "importSettings") {
            if (val.is_object()) {
                out.importSettings = fromJson_NativeGameAssetImportSettings(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameAsset(const NativeGameAsset& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameAsset::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGameAsset::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(NativeGameAsset::kOmitted_digest)) {
        obj["digest"] = nlohmann::json(value.digest);
    }
    if (!value.omittedFields_.test(NativeGameAsset::kOmitted_path)) {
        obj["path"] = nlohmann::json(value.path);
    }
    if (!value.omittedFields_.test(NativeGameAsset::kOmitted_size)) {
        obj["size"] = nlohmann::json(value.size);
    }
    if (!value.omittedFields_.test(NativeGameAsset::kOmitted_dependencies)) {
        obj["dependencies"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.dependencies)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.importSettings.has_value()) {
        obj["importSettings"] = toJson_NativeGameAssetImportSettings(*value.importSettings);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameAsset& value) { return toJson_NativeGameAsset(value); }

NativeGameInputAction fromJson_NativeGameInputAction(const nlohmann::json& obj) {
    NativeGameInputAction out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameInputAction::kOmitted_id);
            }
        }
        else if (key == "bindings") {
            if (val.is_array()) {
                out.bindings = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(NativeGameInputAction::kOmitted_bindings);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameInputAction(const NativeGameInputAction& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameInputAction::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGameInputAction::kOmitted_bindings)) {
        obj["bindings"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.bindings)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameInputAction& value) { return toJson_NativeGameInputAction(value); }

NativeGameFixedCamera fromJson_NativeGameFixedCamera(const nlohmann::json& obj) {
    NativeGameFixedCamera out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "position") {
            if ((val.is_array() && val.size() == 3)) {
                out.position = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameFixedCamera::kOmitted_position);
            }
        }
        else if (key == "target") {
            if ((val.is_array() && val.size() == 3)) {
                out.target = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameFixedCamera::kOmitted_target);
            }
        }
        else if (key == "fov") {
            if (val.is_number()) {
                out.fov = val.get<double>();
                out.omittedFields_.reset(NativeGameFixedCamera::kOmitted_fov);
            }
        }
        else if (key == "up") {
            if ((val.is_array() && val.size() == 3)) {
                out.up = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
            }
        }
        else if (key == "near") {
            if (val.is_number()) {
                out.near = val.get<double>();
            }
        }
        else if (key == "far") {
            if (val.is_number()) {
                out.far = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameFixedCamera(const NativeGameFixedCamera& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameFixedCamera::kOmitted_position)) {
        obj["position"] = [&]() { const auto& tup = (value.position); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameFixedCamera::kOmitted_target)) {
        obj["target"] = [&]() { const auto& tup = (value.target); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameFixedCamera::kOmitted_fov)) {
        obj["fov"] = nlohmann::json(value.fov);
    }
    if (value.up.has_value()) {
        obj["up"] = [&]() { const auto& tup = (*value.up); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (value.near.has_value()) {
        obj["near"] = nlohmann::json(*value.near);
    }
    if (value.far.has_value()) {
        obj["far"] = nlohmann::json(*value.far);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameFixedCamera& value) { return toJson_NativeGameFixedCamera(value); }

NativeGameFirstPersonCamera fromJson_NativeGameFirstPersonCamera(const nlohmann::json& obj) {
    NativeGameFirstPersonCamera out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameFirstPersonCamera::kOmitted_kind);
            }
        }
        else if (key == "targetId") {
            if (val.is_string()) {
                out.targetId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameFirstPersonCamera::kOmitted_targetId);
            }
        }
        else if (key == "offset") {
            if ((val.is_array() && val.size() == 3)) {
                out.offset = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameFirstPersonCamera::kOmitted_offset);
            }
        }
        else if (key == "yaw") {
            if (val.is_number()) {
                out.yaw = val.get<double>();
                out.omittedFields_.reset(NativeGameFirstPersonCamera::kOmitted_yaw);
            }
        }
        else if (key == "pitch") {
            if (val.is_number()) {
                out.pitch = val.get<double>();
                out.omittedFields_.reset(NativeGameFirstPersonCamera::kOmitted_pitch);
            }
        }
        else if (key == "sensitivity") {
            if (val.is_number()) {
                out.sensitivity = val.get<double>();
                out.omittedFields_.reset(NativeGameFirstPersonCamera::kOmitted_sensitivity);
            }
        }
        else if (key == "minPitch") {
            if (val.is_number()) {
                out.minPitch = val.get<double>();
                out.omittedFields_.reset(NativeGameFirstPersonCamera::kOmitted_minPitch);
            }
        }
        else if (key == "maxPitch") {
            if (val.is_number()) {
                out.maxPitch = val.get<double>();
                out.omittedFields_.reset(NativeGameFirstPersonCamera::kOmitted_maxPitch);
            }
        }
        else if (key == "fov") {
            if (val.is_number()) {
                out.fov = val.get<double>();
                out.omittedFields_.reset(NativeGameFirstPersonCamera::kOmitted_fov);
            }
        }
        else if (key == "near") {
            if (val.is_number()) {
                out.near = val.get<double>();
                out.omittedFields_.reset(NativeGameFirstPersonCamera::kOmitted_near);
            }
        }
        else if (key == "far") {
            if (val.is_number()) {
                out.far = val.get<double>();
                out.omittedFields_.reset(NativeGameFirstPersonCamera::kOmitted_far);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameFirstPersonCamera(const NativeGameFirstPersonCamera& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameFirstPersonCamera::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameFirstPersonCamera::kOmitted_targetId)) {
        obj["targetId"] = nlohmann::json(value.targetId);
    }
    if (!value.omittedFields_.test(NativeGameFirstPersonCamera::kOmitted_offset)) {
        obj["offset"] = [&]() { const auto& tup = (value.offset); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameFirstPersonCamera::kOmitted_yaw)) {
        obj["yaw"] = nlohmann::json(value.yaw);
    }
    if (!value.omittedFields_.test(NativeGameFirstPersonCamera::kOmitted_pitch)) {
        obj["pitch"] = nlohmann::json(value.pitch);
    }
    if (!value.omittedFields_.test(NativeGameFirstPersonCamera::kOmitted_sensitivity)) {
        obj["sensitivity"] = nlohmann::json(value.sensitivity);
    }
    if (!value.omittedFields_.test(NativeGameFirstPersonCamera::kOmitted_minPitch)) {
        obj["minPitch"] = nlohmann::json(value.minPitch);
    }
    if (!value.omittedFields_.test(NativeGameFirstPersonCamera::kOmitted_maxPitch)) {
        obj["maxPitch"] = nlohmann::json(value.maxPitch);
    }
    if (!value.omittedFields_.test(NativeGameFirstPersonCamera::kOmitted_fov)) {
        obj["fov"] = nlohmann::json(value.fov);
    }
    if (!value.omittedFields_.test(NativeGameFirstPersonCamera::kOmitted_near)) {
        obj["near"] = nlohmann::json(value.near);
    }
    if (!value.omittedFields_.test(NativeGameFirstPersonCamera::kOmitted_far)) {
        obj["far"] = nlohmann::json(value.far);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameFirstPersonCamera& value) { return toJson_NativeGameFirstPersonCamera(value); }

NativeGameCamera fromJson_NativeGameCamera(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "firstPerson")) {
            return fromJson_NativeGameFirstPersonCamera(val);
        }
    }
    if (val.is_object()) { return fromJson_NativeGameFixedCamera(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameCamera(const NativeGameCamera& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameFixedCamera>) {
            return toJson_NativeGameFixedCamera(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameFirstPersonCamera>) {
            return toJson_NativeGameFirstPersonCamera(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameCamera& val) { return toJson_NativeGameCamera(val); }

NativeGamePresentation fromJson_NativeGamePresentation(const nlohmann::json& obj) {
    NativeGamePresentation out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "aspectRatio") {
            if (val.is_number()) {
                out.aspectRatio = val.get<double>();
                out.omittedFields_.reset(NativeGamePresentation::kOmitted_aspectRatio);
            }
        }
        else if (key == "hudWidth") {
            if (val.is_number()) {
                out.hudWidth = val.get<double>();
                out.omittedFields_.reset(NativeGamePresentation::kOmitted_hudWidth);
            }
        }
        else if (key == "hudHeight") {
            if (val.is_number()) {
                out.hudHeight = val.get<double>();
                out.omittedFields_.reset(NativeGamePresentation::kOmitted_hudHeight);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGamePresentation(const NativeGamePresentation& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGamePresentation::kOmitted_aspectRatio)) {
        obj["aspectRatio"] = nlohmann::json(value.aspectRatio);
    }
    if (!value.omittedFields_.test(NativeGamePresentation::kOmitted_hudWidth)) {
        obj["hudWidth"] = nlohmann::json(value.hudWidth);
    }
    if (!value.omittedFields_.test(NativeGamePresentation::kOmitted_hudHeight)) {
        obj["hudHeight"] = nlohmann::json(value.hudHeight);
    }
    return obj;
}

nlohmann::json toJson(const NativeGamePresentation& value) { return toJson_NativeGamePresentation(value); }

NativeGameUiTreeNodesItemPanelAnchor fromJson_NativeGameUiTreeNodesItemPanelAnchor(const nlohmann::json& obj) {
    NativeGameUiTreeNodesItemPanelAnchor out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeGameUiTreeNodesItemPanelAnchor::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeGameUiTreeNodesItemPanelAnchor::kOmitted_y);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameUiTreeNodesItemPanelAnchor(const NativeGameUiTreeNodesItemPanelAnchor& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameUiTreeNodesItemPanelAnchor::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGameUiTreeNodesItemPanelAnchor::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameUiTreeNodesItemPanelAnchor& value) { return toJson_NativeGameUiTreeNodesItemPanelAnchor(value); }

NativeGameUiTreeNodesItemPanelOffset fromJson_NativeGameUiTreeNodesItemPanelOffset(const nlohmann::json& obj) {
    NativeGameUiTreeNodesItemPanelOffset out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeGameUiTreeNodesItemPanelOffset::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeGameUiTreeNodesItemPanelOffset::kOmitted_y);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameUiTreeNodesItemPanelOffset(const NativeGameUiTreeNodesItemPanelOffset& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameUiTreeNodesItemPanelOffset::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGameUiTreeNodesItemPanelOffset::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameUiTreeNodesItemPanelOffset& value) { return toJson_NativeGameUiTreeNodesItemPanelOffset(value); }

NativeGameUiTreeNodesItemPanel fromJson_NativeGameUiTreeNodesItemPanel(const nlohmann::json& obj) {
    NativeGameUiTreeNodesItemPanel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameUiTreeNodesItemPanel::kOmitted_kind);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameUiTreeNodesItemPanel::kOmitted_id);
            }
        }
        else if (key == "parent") {
            if (val.is_string()) {
                out.parent = val.get<std::string>();
            }
        }
        else if (key == "anchor") {
            if (val.is_object()) {
                out.anchor = fromJson_NativeGameUiTreeNodesItemPanelAnchor(val);
            }
        }
        else if (key == "pivot") {
            if (val.is_object()) {
                out.pivot = fromJson_NativeGameUiTreeNodesItemPanelAnchor(val);
            }
        }
        else if (key == "offset") {
            if (val.is_object()) {
                out.offset = fromJson_NativeGameUiTreeNodesItemPanelOffset(val);
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
            }
        }
        else if (key == "visible") {
            if (val.is_boolean()) {
                out.visible = val.get<bool>();
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
            }
        }
        else if (key == "cornerRadius") {
            if (val.is_number()) {
                out.cornerRadius = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameUiTreeNodesItemPanel(const NativeGameUiTreeNodesItemPanel& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameUiTreeNodesItemPanel::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameUiTreeNodesItemPanel::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.parent.has_value()) {
        obj["parent"] = nlohmann::json(*value.parent);
    }
    if (value.anchor.has_value()) {
        obj["anchor"] = toJson_NativeGameUiTreeNodesItemPanelAnchor(*value.anchor);
    }
    if (value.pivot.has_value()) {
        obj["pivot"] = toJson_NativeGameUiTreeNodesItemPanelAnchor(*value.pivot);
    }
    if (value.offset.has_value()) {
        obj["offset"] = toJson_NativeGameUiTreeNodesItemPanelOffset(*value.offset);
    }
    if (value.width.has_value()) {
        obj["width"] = nlohmann::json(*value.width);
    }
    if (value.height.has_value()) {
        obj["height"] = nlohmann::json(*value.height);
    }
    if (value.visible.has_value()) {
        obj["visible"] = nlohmann::json(*value.visible);
    }
    if (value.opacity.has_value()) {
        obj["opacity"] = nlohmann::json(*value.opacity);
    }
    if (value.color.has_value()) {
        obj["color"] = nlohmann::json(*value.color);
    }
    if (value.cornerRadius.has_value()) {
        obj["cornerRadius"] = nlohmann::json(*value.cornerRadius);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameUiTreeNodesItemPanel& value) { return toJson_NativeGameUiTreeNodesItemPanel(value); }

NativeGameUiTreeNodesItemText fromJson_NativeGameUiTreeNodesItemText(const nlohmann::json& obj) {
    NativeGameUiTreeNodesItemText out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameUiTreeNodesItemText::kOmitted_kind);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameUiTreeNodesItemText::kOmitted_id);
            }
        }
        else if (key == "parent") {
            if (val.is_string()) {
                out.parent = val.get<std::string>();
            }
        }
        else if (key == "anchor") {
            if (val.is_object()) {
                out.anchor = fromJson_NativeGameUiTreeNodesItemPanelAnchor(val);
            }
        }
        else if (key == "pivot") {
            if (val.is_object()) {
                out.pivot = fromJson_NativeGameUiTreeNodesItemPanelAnchor(val);
            }
        }
        else if (key == "offset") {
            if (val.is_object()) {
                out.offset = fromJson_NativeGameUiTreeNodesItemPanelOffset(val);
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
            }
        }
        else if (key == "visible") {
            if (val.is_boolean()) {
                out.visible = val.get<bool>();
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
            }
        }
        else if (key == "size") {
            if (val.is_number()) {
                out.size = val.get<double>();
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
            }
        }
        else if (key == "fontId") {
            if (val.is_string()) {
                out.fontId = val.get<std::string>();
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
                out.omittedFields_.reset(NativeGameUiTreeNodesItemText::kOmitted_text);
            }
        }
        else if (key == "align") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameUiTreeNodesItemTextAlign(val.get_ref<const std::string&>())) {
                    out.align = *parsed;
                }
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameUiTreeNodesItemText(const NativeGameUiTreeNodesItemText& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameUiTreeNodesItemText::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameUiTreeNodesItemText::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.parent.has_value()) {
        obj["parent"] = nlohmann::json(*value.parent);
    }
    if (value.anchor.has_value()) {
        obj["anchor"] = toJson_NativeGameUiTreeNodesItemPanelAnchor(*value.anchor);
    }
    if (value.pivot.has_value()) {
        obj["pivot"] = toJson_NativeGameUiTreeNodesItemPanelAnchor(*value.pivot);
    }
    if (value.offset.has_value()) {
        obj["offset"] = toJson_NativeGameUiTreeNodesItemPanelOffset(*value.offset);
    }
    if (value.width.has_value()) {
        obj["width"] = nlohmann::json(*value.width);
    }
    if (value.height.has_value()) {
        obj["height"] = nlohmann::json(*value.height);
    }
    if (value.visible.has_value()) {
        obj["visible"] = nlohmann::json(*value.visible);
    }
    if (value.opacity.has_value()) {
        obj["opacity"] = nlohmann::json(*value.opacity);
    }
    if (value.size.has_value()) {
        obj["size"] = nlohmann::json(*value.size);
    }
    if (value.color.has_value()) {
        obj["color"] = nlohmann::json(*value.color);
    }
    if (value.fontId.has_value()) {
        obj["fontId"] = nlohmann::json(*value.fontId);
    }
    if (!value.omittedFields_.test(NativeGameUiTreeNodesItemText::kOmitted_text)) {
        obj["text"] = nlohmann::json(value.text);
    }
    if (value.align.has_value()) {
        obj["align"] = nlohmann::json(std::string(toJsonString(*value.align)));
    }
    return obj;
}

nlohmann::json toJson(const NativeGameUiTreeNodesItemText& value) { return toJson_NativeGameUiTreeNodesItemText(value); }

NativeGameUiTreeNodesItemBar fromJson_NativeGameUiTreeNodesItemBar(const nlohmann::json& obj) {
    NativeGameUiTreeNodesItemBar out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameUiTreeNodesItemBar::kOmitted_kind);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameUiTreeNodesItemBar::kOmitted_id);
            }
        }
        else if (key == "parent") {
            if (val.is_string()) {
                out.parent = val.get<std::string>();
            }
        }
        else if (key == "anchor") {
            if (val.is_object()) {
                out.anchor = fromJson_NativeGameUiTreeNodesItemPanelAnchor(val);
            }
        }
        else if (key == "pivot") {
            if (val.is_object()) {
                out.pivot = fromJson_NativeGameUiTreeNodesItemPanelAnchor(val);
            }
        }
        else if (key == "offset") {
            if (val.is_object()) {
                out.offset = fromJson_NativeGameUiTreeNodesItemPanelOffset(val);
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
            }
        }
        else if (key == "visible") {
            if (val.is_boolean()) {
                out.visible = val.get<bool>();
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
            }
        }
        else if (key == "value") {
            if (val.is_number()) {
                out.value = val.get<double>();
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
            }
        }
        else if (key == "background") {
            if (val.is_string()) {
                out.background = val.get<std::string>();
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameUiTreeNodesItemBarDirection(val.get_ref<const std::string&>())) {
                    out.direction = *parsed;
                }
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameUiTreeNodesItemBar(const NativeGameUiTreeNodesItemBar& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameUiTreeNodesItemBar::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameUiTreeNodesItemBar::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.parent.has_value()) {
        obj["parent"] = nlohmann::json(*value.parent);
    }
    if (value.anchor.has_value()) {
        obj["anchor"] = toJson_NativeGameUiTreeNodesItemPanelAnchor(*value.anchor);
    }
    if (value.pivot.has_value()) {
        obj["pivot"] = toJson_NativeGameUiTreeNodesItemPanelAnchor(*value.pivot);
    }
    if (value.offset.has_value()) {
        obj["offset"] = toJson_NativeGameUiTreeNodesItemPanelOffset(*value.offset);
    }
    if (value.width.has_value()) {
        obj["width"] = nlohmann::json(*value.width);
    }
    if (value.height.has_value()) {
        obj["height"] = nlohmann::json(*value.height);
    }
    if (value.visible.has_value()) {
        obj["visible"] = nlohmann::json(*value.visible);
    }
    if (value.opacity.has_value()) {
        obj["opacity"] = nlohmann::json(*value.opacity);
    }
    if (value.value.has_value()) {
        obj["value"] = nlohmann::json(*value.value);
    }
    if (value.max.has_value()) {
        obj["max"] = nlohmann::json(*value.max);
    }
    if (value.color.has_value()) {
        obj["color"] = nlohmann::json(*value.color);
    }
    if (value.background.has_value()) {
        obj["background"] = nlohmann::json(*value.background);
    }
    if (value.direction.has_value()) {
        obj["direction"] = nlohmann::json(std::string(toJsonString(*value.direction)));
    }
    return obj;
}

nlohmann::json toJson(const NativeGameUiTreeNodesItemBar& value) { return toJson_NativeGameUiTreeNodesItemBar(value); }

NativeGameUiTreeNodesItem fromJson_NativeGameUiTreeNodesItem(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "panel") {
                return fromJson_NativeGameUiTreeNodesItemPanel(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "text") {
                return fromJson_NativeGameUiTreeNodesItemText(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "bar") {
                return fromJson_NativeGameUiTreeNodesItemBar(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameUiTreeNodesItem(const NativeGameUiTreeNodesItem& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameUiTreeNodesItemPanel>) {
            return toJson_NativeGameUiTreeNodesItemPanel(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameUiTreeNodesItemText>) {
            return toJson_NativeGameUiTreeNodesItemText(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameUiTreeNodesItemBar>) {
            return toJson_NativeGameUiTreeNodesItemBar(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameUiTreeNodesItem& val) { return toJson_NativeGameUiTreeNodesItem(val); }

NativeGameUiTree fromJson_NativeGameUiTree(const nlohmann::json& obj) {
    NativeGameUiTree out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "safeArea") {
            if (val.is_boolean()) {
                out.safeArea = val.get<bool>();
            }
        }
        else if (key == "nodes") {
            if (val.is_array()) {
                out.nodes = [&]() { std::vector<NativeGameUiTreeNodesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameUiTreeNodesItem(el)); } return v; }();
                out.omittedFields_.reset(NativeGameUiTree::kOmitted_nodes);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameUiTree(const NativeGameUiTree& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.safeArea.has_value()) {
        obj["safeArea"] = nlohmann::json(*value.safeArea);
    }
    if (!value.omittedFields_.test(NativeGameUiTree::kOmitted_nodes)) {
        obj["nodes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.nodes)) { a.push_back(toJson_NativeGameUiTreeNodesItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameUiTree& value) { return toJson_NativeGameUiTree(value); }

NativeGameHudWidgetText fromJson_NativeGameHudWidgetText(const nlohmann::json& obj) {
    NativeGameHudWidgetText out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameHudWidgetText::kOmitted_kind);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameHudWidgetText::kOmitted_id);
            }
        }
        else if (key == "bounds") {
            if ((val.is_array() && val.size() == 4)) {
                out.bounds = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(NativeGameHudWidgetText::kOmitted_bounds);
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
                out.omittedFields_.reset(NativeGameHudWidgetText::kOmitted_text);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameHudWidgetText(const NativeGameHudWidgetText& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameHudWidgetText::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameHudWidgetText::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGameHudWidgetText::kOmitted_bounds)) {
        obj["bounds"] = [&]() { const auto& tup = (value.bounds); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameHudWidgetText::kOmitted_text)) {
        obj["text"] = nlohmann::json(value.text);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameHudWidgetText& value) { return toJson_NativeGameHudWidgetText(value); }

NativeGameHudWidgetButton fromJson_NativeGameHudWidgetButton(const nlohmann::json& obj) {
    NativeGameHudWidgetButton out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameHudWidgetButton::kOmitted_kind);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameHudWidgetButton::kOmitted_id);
            }
        }
        else if (key == "bounds") {
            if ((val.is_array() && val.size() == 4)) {
                out.bounds = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(NativeGameHudWidgetButton::kOmitted_bounds);
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
                out.omittedFields_.reset(NativeGameHudWidgetButton::kOmitted_text);
            }
        }
        else if (key == "action") {
            if (val.is_string()) {
                out.action = val.get<std::string>();
                out.omittedFields_.reset(NativeGameHudWidgetButton::kOmitted_action);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameHudWidgetButton(const NativeGameHudWidgetButton& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameHudWidgetButton::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameHudWidgetButton::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGameHudWidgetButton::kOmitted_bounds)) {
        obj["bounds"] = [&]() { const auto& tup = (value.bounds); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameHudWidgetButton::kOmitted_text)) {
        obj["text"] = nlohmann::json(value.text);
    }
    if (!value.omittedFields_.test(NativeGameHudWidgetButton::kOmitted_action)) {
        obj["action"] = nlohmann::json(value.action);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameHudWidgetButton& value) { return toJson_NativeGameHudWidgetButton(value); }

NativeGameHudWidget fromJson_NativeGameHudWidget(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "text") {
                return fromJson_NativeGameHudWidgetText(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "button") {
                return fromJson_NativeGameHudWidgetButton(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameHudWidget(const NativeGameHudWidget& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameHudWidgetText>) {
            return toJson_NativeGameHudWidgetText(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameHudWidgetButton>) {
            return toJson_NativeGameHudWidgetButton(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameHudWidget& val) { return toJson_NativeGameHudWidget(val); }

NativeGameMultiplayerConfig fromJson_NativeGameMultiplayerConfig(const nlohmann::json& obj) {
    NativeGameMultiplayerConfig out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "enabled") {
            if (val.is_boolean()) {
                out.enabled = val.get<bool>();
                out.omittedFields_.reset(NativeGameMultiplayerConfig::kOmitted_enabled);
            }
        }
        else if (key == "maxPlayers") {
            if (val.is_number()) {
                out.maxPlayers = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameMultiplayerConfig::kOmitted_maxPlayers);
            }
        }
        else if (key == "tickRate") {
            if (val.is_number()) {
                out.tickRate = detail::toInt64(val);
            }
        }
        else if (key == "snapshotRate") {
            if (val.is_number()) {
                out.snapshotRate = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameMultiplayerConfig::kOmitted_snapshotRate);
            }
        }
        else if (key == "reconnectGraceSeconds") {
            if (val.is_number()) {
                out.reconnectGraceSeconds = val.get<double>();
                out.omittedFields_.reset(NativeGameMultiplayerConfig::kOmitted_reconnectGraceSeconds);
            }
        }
        else if (key == "endpoint") {
            if (val.is_string()) {
                out.endpoint = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameMultiplayerConfig(const NativeGameMultiplayerConfig& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameMultiplayerConfig::kOmitted_enabled)) {
        obj["enabled"] = nlohmann::json(value.enabled);
    }
    if (!value.omittedFields_.test(NativeGameMultiplayerConfig::kOmitted_maxPlayers)) {
        obj["maxPlayers"] = nlohmann::json(value.maxPlayers);
    }
    if (value.tickRate.has_value()) {
        obj["tickRate"] = nlohmann::json(*value.tickRate);
    }
    if (!value.omittedFields_.test(NativeGameMultiplayerConfig::kOmitted_snapshotRate)) {
        obj["snapshotRate"] = nlohmann::json(value.snapshotRate);
    }
    if (!value.omittedFields_.test(NativeGameMultiplayerConfig::kOmitted_reconnectGraceSeconds)) {
        obj["reconnectGraceSeconds"] = nlohmann::json(value.reconnectGraceSeconds);
    }
    if (value.endpoint.has_value()) {
        obj["endpoint"] = nlohmann::json(*value.endpoint);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameMultiplayerConfig& value) { return toJson_NativeGameMultiplayerConfig(value); }

NativeGamePhysicsMaterial fromJson_NativeGamePhysicsMaterial(const nlohmann::json& obj) {
    NativeGamePhysicsMaterial out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGamePhysicsMaterial::kOmitted_id);
            }
        }
        else if (key == "friction") {
            if (val.is_number()) {
                out.friction = val.get<double>();
                out.omittedFields_.reset(NativeGamePhysicsMaterial::kOmitted_friction);
            }
        }
        else if (key == "restitution") {
            if (val.is_number()) {
                out.restitution = val.get<double>();
                out.omittedFields_.reset(NativeGamePhysicsMaterial::kOmitted_restitution);
            }
        }
        else if (key == "linearDamping") {
            if (val.is_number()) {
                out.linearDamping = val.get<double>();
            }
        }
        else if (key == "angularDamping") {
            if (val.is_number()) {
                out.angularDamping = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGamePhysicsMaterial(const NativeGamePhysicsMaterial& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGamePhysicsMaterial::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGamePhysicsMaterial::kOmitted_friction)) {
        obj["friction"] = nlohmann::json(value.friction);
    }
    if (!value.omittedFields_.test(NativeGamePhysicsMaterial::kOmitted_restitution)) {
        obj["restitution"] = nlohmann::json(value.restitution);
    }
    if (value.linearDamping.has_value()) {
        obj["linearDamping"] = nlohmann::json(*value.linearDamping);
    }
    if (value.angularDamping.has_value()) {
        obj["angularDamping"] = nlohmann::json(*value.angularDamping);
    }
    return obj;
}

nlohmann::json toJson(const NativeGamePhysicsMaterial& value) { return toJson_NativeGamePhysicsMaterial(value); }

NativeGameTouchButtonPosition fromJson_NativeGameTouchButtonPosition(const nlohmann::json& obj) {
    NativeGameTouchButtonPosition out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeGameTouchButtonPosition::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeGameTouchButtonPosition::kOmitted_y);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameTouchButtonPosition(const NativeGameTouchButtonPosition& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameTouchButtonPosition::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGameTouchButtonPosition::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameTouchButtonPosition& value) { return toJson_NativeGameTouchButtonPosition(value); }

NativeGameTouchButton fromJson_NativeGameTouchButton(const nlohmann::json& obj) {
    NativeGameTouchButton out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "action") {
            if (val.is_string()) {
                out.action = val.get<std::string>();
                out.omittedFields_.reset(NativeGameTouchButton::kOmitted_action);
            }
        }
        else if (key == "label") {
            if (val.is_string()) {
                out.label = val.get<std::string>();
                out.omittedFields_.reset(NativeGameTouchButton::kOmitted_label);
            }
        }
        else if (key == "position") {
            if (val.is_object()) {
                out.position = fromJson_NativeGameTouchButtonPosition(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameTouchButton(const NativeGameTouchButton& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameTouchButton::kOmitted_action)) {
        obj["action"] = nlohmann::json(value.action);
    }
    if (!value.omittedFields_.test(NativeGameTouchButton::kOmitted_label)) {
        obj["label"] = nlohmann::json(value.label);
    }
    if (value.position.has_value()) {
        obj["position"] = toJson_NativeGameTouchButtonPosition(*value.position);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameTouchButton& value) { return toJson_NativeGameTouchButton(value); }

NativeGameTouchControls fromJson_NativeGameTouchControls(const nlohmann::json& obj) {
    NativeGameTouchControls out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "enabled") {
            if (val.is_boolean()) {
                out.enabled = val.get<bool>();
            }
        }
        else if (key == "layout") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameTouchControlsLayout(val.get_ref<const std::string&>())) {
                    out.layout = *parsed;
                }
            }
        }
        else if (key == "deadzone") {
            if (val.is_number()) {
                out.deadzone = val.get<double>();
            }
        }
        else if (key == "lookSensitivity") {
            if (val.is_number()) {
                out.lookSensitivity = val.get<double>();
            }
        }
        else if (key == "buttons") {
            if (val.is_array()) {
                out.buttons = [&]() { std::vector<NativeGameTouchButton> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameTouchButton(el)); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameTouchControls(const NativeGameTouchControls& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.enabled.has_value()) {
        obj["enabled"] = nlohmann::json(*value.enabled);
    }
    if (value.layout.has_value()) {
        obj["layout"] = nlohmann::json(std::string(toJsonString(*value.layout)));
    }
    if (value.deadzone.has_value()) {
        obj["deadzone"] = nlohmann::json(*value.deadzone);
    }
    if (value.lookSensitivity.has_value()) {
        obj["lookSensitivity"] = nlohmann::json(*value.lookSensitivity);
    }
    if (value.buttons.has_value()) {
        obj["buttons"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.buttons)) { a.push_back(toJson_NativeGameTouchButton(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameTouchControls& value) { return toJson_NativeGameTouchControls(value); }

NativeGame3dDocument fromJson_NativeGame3dDocument(const nlohmann::json& obj) {
    NativeGame3dDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schemaVersion") {
            if (val.is_number()) {
                out.schemaVersion = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame3dDocument::kOmitted_schemaVersion);
            }
        }
        else if (key == "engine") {
            if (val.is_string()) {
                out.engine = val.get<std::string>();
                out.omittedFields_.reset(NativeGame3dDocument::kOmitted_engine);
            }
        }
        else if (key == "dimension") {
            if (val.is_string()) {
                out.dimension = val.get<std::string>();
                out.omittedFields_.reset(NativeGame3dDocument::kOmitted_dimension);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGame3dDocument::kOmitted_id);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(NativeGame3dDocument::kOmitted_title);
            }
        }
        else if (key == "revision") {
            if (val.is_number()) {
                out.revision = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame3dDocument::kOmitted_revision);
            }
        }
        else if (key == "initialSceneId") {
            if (val.is_string()) {
                out.initialSceneId = val.get<std::string>();
                out.omittedFields_.reset(NativeGame3dDocument::kOmitted_initialSceneId);
            }
        }
        else if (key == "gravity") {
            if ((val.is_array() && val.size() == 3)) {
                out.gravity = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
            }
        }
        else if (key == "scenes") {
            if (val.is_array()) {
                out.scenes = [&]() { std::vector<NativeGameScene> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameScene(el)); } return v; }();
                out.omittedFields_.reset(NativeGame3dDocument::kOmitted_scenes);
            }
        }
        else if (key == "prefabs") {
            if (val.is_array()) {
                out.prefabs = [&]() { std::vector<NativeGamePrefab> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGamePrefab(el)); } return v; }();
                out.omittedFields_.reset(NativeGame3dDocument::kOmitted_prefabs);
            }
        }
        else if (key == "scripts") {
            if (val.is_array()) {
                out.scripts = [&]() { std::vector<NativeGameScript> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameScript(el)); } return v; }();
                out.omittedFields_.reset(NativeGame3dDocument::kOmitted_scripts);
            }
        }
        else if (key == "assets") {
            if (val.is_array()) {
                out.assets = [&]() { std::vector<NativeGameAsset> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameAsset(el)); } return v; }();
                out.omittedFields_.reset(NativeGame3dDocument::kOmitted_assets);
            }
        }
        else if (key == "inputActions") {
            if (val.is_array()) {
                out.inputActions = [&]() { std::vector<NativeGameInputAction> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameInputAction(el)); } return v; }();
                out.omittedFields_.reset(NativeGame3dDocument::kOmitted_inputActions);
            }
        }
        else if (key == "camera") {
            out.camera = fromJson_NativeGameCamera(val);
        }
        else if (key == "presentation") {
            if (val.is_object()) {
                out.presentation = fromJson_NativeGamePresentation(val);
            }
        }
        else if (key == "ui") {
            if (val.is_object()) {
                out.ui = fromJson_NativeGameUiTree(val);
            }
        }
        else if (key == "hud") {
            if (val.is_array()) {
                out.hud = [&]() { std::vector<NativeGameHudWidget> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameHudWidget(el)); } return v; }();
                out.omittedFields_.reset(NativeGame3dDocument::kOmitted_hud);
            }
        }
        else if (key == "multiplayer") {
            if (val.is_object()) {
                out.multiplayer = fromJson_NativeGameMultiplayerConfig(val);
            }
        }
        else if (key == "physicsMaterials") {
            if (val.is_array()) {
                out.physicsMaterials = [&]() { std::vector<NativeGamePhysicsMaterial> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGamePhysicsMaterial(el)); } return v; }();
            }
        }
        else if (key == "touchControls") {
            if (val.is_object()) {
                out.touchControls = fromJson_NativeGameTouchControls(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame3dDocument(const NativeGame3dDocument& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame3dDocument::kOmitted_schemaVersion)) {
        obj["schemaVersion"] = nlohmann::json(value.schemaVersion);
    }
    if (!value.omittedFields_.test(NativeGame3dDocument::kOmitted_engine)) {
        obj["engine"] = nlohmann::json(value.engine);
    }
    if (!value.omittedFields_.test(NativeGame3dDocument::kOmitted_dimension)) {
        obj["dimension"] = nlohmann::json(value.dimension);
    }
    if (!value.omittedFields_.test(NativeGame3dDocument::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGame3dDocument::kOmitted_title)) {
        obj["title"] = nlohmann::json(value.title);
    }
    if (!value.omittedFields_.test(NativeGame3dDocument::kOmitted_revision)) {
        obj["revision"] = nlohmann::json(value.revision);
    }
    if (!value.omittedFields_.test(NativeGame3dDocument::kOmitted_initialSceneId)) {
        obj["initialSceneId"] = nlohmann::json(value.initialSceneId);
    }
    if (value.gravity.has_value()) {
        obj["gravity"] = [&]() { const auto& tup = (*value.gravity); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGame3dDocument::kOmitted_scenes)) {
        obj["scenes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.scenes)) { a.push_back(toJson_NativeGameScene(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame3dDocument::kOmitted_prefabs)) {
        obj["prefabs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.prefabs)) { a.push_back(toJson_NativeGamePrefab(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame3dDocument::kOmitted_scripts)) {
        obj["scripts"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.scripts)) { a.push_back(toJson_NativeGameScript(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame3dDocument::kOmitted_assets)) {
        obj["assets"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.assets)) { a.push_back(toJson_NativeGameAsset(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame3dDocument::kOmitted_inputActions)) {
        obj["inputActions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.inputActions)) { a.push_back(toJson_NativeGameInputAction(el)); } return a; }();
    }
    if (value.camera.has_value()) {
        obj["camera"] = toJson_NativeGameCamera(*value.camera);
    }
    if (value.presentation.has_value()) {
        obj["presentation"] = toJson_NativeGamePresentation(*value.presentation);
    }
    if (value.ui.has_value()) {
        obj["ui"] = toJson_NativeGameUiTree(*value.ui);
    }
    if (!value.omittedFields_.test(NativeGame3dDocument::kOmitted_hud)) {
        obj["hud"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.hud)) { a.push_back(toJson_NativeGameHudWidget(el)); } return a; }();
    }
    if (value.multiplayer.has_value()) {
        obj["multiplayer"] = toJson_NativeGameMultiplayerConfig(*value.multiplayer);
    }
    if (value.physicsMaterials.has_value()) {
        obj["physicsMaterials"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.physicsMaterials)) { a.push_back(toJson_NativeGamePhysicsMaterial(el)); } return a; }();
    }
    if (value.touchControls.has_value()) {
        obj["touchControls"] = toJson_NativeGameTouchControls(*value.touchControls);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame3dDocument& value) { return toJson_NativeGame3dDocument(value); }

NativeGame2dTransform fromJson_NativeGame2dTransform(const nlohmann::json& obj) {
    NativeGame2dTransform out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeGame2dTransform::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeGame2dTransform::kOmitted_y);
            }
        }
        else if (key == "rotation") {
            if (val.is_number()) {
                out.rotation = val.get<double>();
                out.omittedFields_.reset(NativeGame2dTransform::kOmitted_rotation);
            }
        }
        else if (key == "scaleX") {
            if (val.is_number()) {
                out.scaleX = val.get<double>();
                out.omittedFields_.reset(NativeGame2dTransform::kOmitted_scaleX);
            }
        }
        else if (key == "scaleY") {
            if (val.is_number()) {
                out.scaleY = val.get<double>();
                out.omittedFields_.reset(NativeGame2dTransform::kOmitted_scaleY);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dTransform(const NativeGame2dTransform& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dTransform::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGame2dTransform::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    if (!value.omittedFields_.test(NativeGame2dTransform::kOmitted_rotation)) {
        obj["rotation"] = nlohmann::json(value.rotation);
    }
    if (!value.omittedFields_.test(NativeGame2dTransform::kOmitted_scaleX)) {
        obj["scaleX"] = nlohmann::json(value.scaleX);
    }
    if (!value.omittedFields_.test(NativeGame2dTransform::kOmitted_scaleY)) {
        obj["scaleY"] = nlohmann::json(value.scaleY);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dTransform& value) { return toJson_NativeGame2dTransform(value); }

NativeGame2dPrefabOverride fromJson_NativeGame2dPrefabOverride(const nlohmann::json& obj) {
    NativeGame2dPrefabOverride out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dPrefabOverride::kOmitted_entityId);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            }
        }
        else if (key == "transform") {
            if (val.is_object()) {
                out.transform = fromJson_NativeGame2dTransform(val);
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
            }
        }
        else if (key == "behaviors") {
            if (val.is_array()) {
                out.behaviors = [&]() { std::vector<NativeGameBehavior> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameBehavior(el)); } return v; }();
            }
        }
        else if (key == "assetIds") {
            if (val.is_array()) {
                out.assetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dPrefabOverride(const NativeGame2dPrefabOverride& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dPrefabOverride::kOmitted_entityId)) {
        obj["entityId"] = nlohmann::json(value.entityId);
    }
    if (value.name.has_value()) {
        obj["name"] = nlohmann::json(*value.name);
    }
    if (value.transform.has_value()) {
        obj["transform"] = toJson_NativeGame2dTransform(*value.transform);
    }
    if (value.props.has_value()) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.props)) { o[mk] = toJson(mv); } return o; }();
    }
    if (value.behaviors.has_value()) {
        obj["behaviors"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.behaviors)) { a.push_back(toJson_NativeGameBehavior(el)); } return a; }();
    }
    if (value.assetIds.has_value()) {
        obj["assetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.assetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dPrefabOverride& value) { return toJson_NativeGame2dPrefabOverride(value); }

NativeGame2dEntityBody2dVelocity fromJson_NativeGame2dEntityBody2dVelocity(const nlohmann::json& obj) {
    NativeGame2dEntityBody2dVelocity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityBody2dVelocity::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityBody2dVelocity::kOmitted_y);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dEntityBody2dVelocity(const NativeGame2dEntityBody2dVelocity& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dEntityBody2dVelocity::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityBody2dVelocity::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dEntityBody2dVelocity& value) { return toJson_NativeGame2dEntityBody2dVelocity(value); }

NativeGame2dEntityBody2d fromJson_NativeGame2dEntityBody2d(const nlohmann::json& obj) {
    NativeGame2dEntityBody2d out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGame2dEntityBody2dType(val.get_ref<const std::string&>())) {
                    out.type = *parsed;
                    out.omittedFields_.reset(NativeGame2dEntityBody2d::kOmitted_type);
                }
            }
        }
        else if (key == "velocity") {
            if (val.is_object()) {
                out.velocity = fromJson_NativeGame2dEntityBody2dVelocity(val);
                out.omittedFields_.reset(NativeGame2dEntityBody2d::kOmitted_velocity);
            }
        }
        else if (key == "gravityScale") {
            if (val.is_number()) {
                out.gravityScale = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dEntityBody2d(const NativeGame2dEntityBody2d& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dEntityBody2d::kOmitted_type)) {
        obj["type"] = nlohmann::json(std::string(toJsonString(value.type)));
    }
    if (!value.omittedFields_.test(NativeGame2dEntityBody2d::kOmitted_velocity)) {
        obj["velocity"] = toJson_NativeGame2dEntityBody2dVelocity(value.velocity);
    }
    if (value.gravityScale.has_value()) {
        obj["gravityScale"] = nlohmann::json(*value.gravityScale);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dEntityBody2d& value) { return toJson_NativeGame2dEntityBody2d(value); }

NativeGame2dEntityCollider2d fromJson_NativeGame2dEntityCollider2d(const nlohmann::json& obj) {
    NativeGame2dEntityCollider2d out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityCollider2d::kOmitted_width);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityCollider2d::kOmitted_height);
            }
        }
        else if (key == "sensor") {
            if (val.is_boolean()) {
                out.sensor = val.get<bool>();
                out.omittedFields_.reset(NativeGame2dEntityCollider2d::kOmitted_sensor);
            }
        }
        else if (key == "category") {
            if (val.is_number()) {
                out.category = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dEntityCollider2d::kOmitted_category);
            }
        }
        else if (key == "mask") {
            if (val.is_number()) {
                out.mask = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dEntityCollider2d::kOmitted_mask);
            }
        }
        else if (key == "oneWay") {
            if (val.is_boolean()) {
                out.oneWay = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dEntityCollider2d(const NativeGame2dEntityCollider2d& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dEntityCollider2d::kOmitted_width)) {
        obj["width"] = nlohmann::json(value.width);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityCollider2d::kOmitted_height)) {
        obj["height"] = nlohmann::json(value.height);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityCollider2d::kOmitted_sensor)) {
        obj["sensor"] = nlohmann::json(value.sensor);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityCollider2d::kOmitted_category)) {
        obj["category"] = nlohmann::json(value.category);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityCollider2d::kOmitted_mask)) {
        obj["mask"] = nlohmann::json(value.mask);
    }
    if (value.oneWay.has_value()) {
        obj["oneWay"] = nlohmann::json(*value.oneWay);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dEntityCollider2d& value) { return toJson_NativeGame2dEntityCollider2d(value); }

NativeGame2dEntitySpriteFrame fromJson_NativeGame2dEntitySpriteFrame(const nlohmann::json& obj) {
    NativeGame2dEntitySpriteFrame out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dEntitySpriteFrame::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dEntitySpriteFrame::kOmitted_y);
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dEntitySpriteFrame::kOmitted_width);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dEntitySpriteFrame::kOmitted_height);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dEntitySpriteFrame(const NativeGame2dEntitySpriteFrame& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dEntitySpriteFrame::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGame2dEntitySpriteFrame::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    if (!value.omittedFields_.test(NativeGame2dEntitySpriteFrame::kOmitted_width)) {
        obj["width"] = nlohmann::json(value.width);
    }
    if (!value.omittedFields_.test(NativeGame2dEntitySpriteFrame::kOmitted_height)) {
        obj["height"] = nlohmann::json(value.height);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dEntitySpriteFrame& value) { return toJson_NativeGame2dEntitySpriteFrame(value); }

NativeGame2dEntitySprite fromJson_NativeGame2dEntitySprite(const nlohmann::json& obj) {
    NativeGame2dEntitySprite out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dEntitySprite::kOmitted_assetId);
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntitySprite::kOmitted_width);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntitySprite::kOmitted_height);
            }
        }
        else if (key == "layer") {
            if (val.is_number()) {
                out.layer = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dEntitySprite::kOmitted_layer);
            }
        }
        else if (key == "frame") {
            if (val.is_object()) {
                out.frame = fromJson_NativeGame2dEntitySpriteFrame(val);
            }
        }
        else if (key == "tint") {
            if (val.is_string()) {
                out.tint = val.get<std::string>();
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
            }
        }
        else if (key == "blend") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGame2dEntitySpriteBlend(val.get_ref<const std::string&>())) {
                    out.blend = *parsed;
                }
            }
        }
        else if (key == "unlit") {
            if (val.is_boolean()) {
                out.unlit = val.get<bool>();
            }
        }
        else if (key == "flipX") {
            if (val.is_boolean()) {
                out.flipX = val.get<bool>();
            }
        }
        else if (key == "faceMotion") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGame2dEntitySpriteFaceMotion(val.get_ref<const std::string&>())) {
                    out.faceMotion = *parsed;
                }
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dEntitySprite(const NativeGame2dEntitySprite& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dEntitySprite::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (!value.omittedFields_.test(NativeGame2dEntitySprite::kOmitted_width)) {
        obj["width"] = nlohmann::json(value.width);
    }
    if (!value.omittedFields_.test(NativeGame2dEntitySprite::kOmitted_height)) {
        obj["height"] = nlohmann::json(value.height);
    }
    if (!value.omittedFields_.test(NativeGame2dEntitySprite::kOmitted_layer)) {
        obj["layer"] = nlohmann::json(value.layer);
    }
    if (value.frame.has_value()) {
        obj["frame"] = toJson_NativeGame2dEntitySpriteFrame(*value.frame);
    }
    if (value.tint.has_value()) {
        obj["tint"] = nlohmann::json(*value.tint);
    }
    if (value.opacity.has_value()) {
        obj["opacity"] = nlohmann::json(*value.opacity);
    }
    if (value.blend.has_value()) {
        obj["blend"] = nlohmann::json(std::string(toJsonString(*value.blend)));
    }
    if (value.unlit.has_value()) {
        obj["unlit"] = nlohmann::json(*value.unlit);
    }
    if (value.flipX.has_value()) {
        obj["flipX"] = nlohmann::json(*value.flipX);
    }
    if (value.faceMotion.has_value()) {
        obj["faceMotion"] = nlohmann::json(std::string(toJsonString(*value.faceMotion)));
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dEntitySprite& value) { return toJson_NativeGame2dEntitySprite(value); }

NativeGame2dEntityAnimatorClipsValue fromJson_NativeGame2dEntityAnimatorClipsValue(const nlohmann::json& obj) {
    NativeGame2dEntityAnimatorClipsValue out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "frames") {
            if (val.is_array()) {
                out.frames = [&]() { std::vector<NativeGame2dEntitySpriteFrame> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dEntitySpriteFrame(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dEntityAnimatorClipsValue::kOmitted_frames);
            }
        }
        else if (key == "ticksPerFrame") {
            if (val.is_number()) {
                out.ticksPerFrame = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dEntityAnimatorClipsValue::kOmitted_ticksPerFrame);
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(NativeGame2dEntityAnimatorClipsValue::kOmitted_loop);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dEntityAnimatorClipsValue(const NativeGame2dEntityAnimatorClipsValue& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dEntityAnimatorClipsValue::kOmitted_frames)) {
        obj["frames"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.frames)) { a.push_back(toJson_NativeGame2dEntitySpriteFrame(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame2dEntityAnimatorClipsValue::kOmitted_ticksPerFrame)) {
        obj["ticksPerFrame"] = nlohmann::json(value.ticksPerFrame);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityAnimatorClipsValue::kOmitted_loop)) {
        obj["loop"] = nlohmann::json(value.loop);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dEntityAnimatorClipsValue& value) { return toJson_NativeGame2dEntityAnimatorClipsValue(value); }

NativeGame2dEntityAnimator fromJson_NativeGame2dEntityAnimator(const nlohmann::json& obj) {
    NativeGame2dEntityAnimator out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "frames") {
            if (val.is_array()) {
                out.frames = [&]() { std::vector<NativeGame2dEntitySpriteFrame> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dEntitySpriteFrame(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dEntityAnimator::kOmitted_frames);
            }
        }
        else if (key == "ticksPerFrame") {
            if (val.is_number()) {
                out.ticksPerFrame = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dEntityAnimator::kOmitted_ticksPerFrame);
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(NativeGame2dEntityAnimator::kOmitted_loop);
            }
        }
        else if (key == "clips") {
            if (val.is_object()) {
                out.clips = [&]() { std::map<std::string, NativeGame2dEntityAnimatorClipsValue> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_NativeGame2dEntityAnimatorClipsValue(mv)); } return m; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dEntityAnimator(const NativeGame2dEntityAnimator& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dEntityAnimator::kOmitted_frames)) {
        obj["frames"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.frames)) { a.push_back(toJson_NativeGame2dEntitySpriteFrame(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame2dEntityAnimator::kOmitted_ticksPerFrame)) {
        obj["ticksPerFrame"] = nlohmann::json(value.ticksPerFrame);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityAnimator::kOmitted_loop)) {
        obj["loop"] = nlohmann::json(value.loop);
    }
    if (value.clips.has_value()) {
        obj["clips"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*value.clips)) { o[mk] = toJson_NativeGame2dEntityAnimatorClipsValue(mv); } return o; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dEntityAnimator& value) { return toJson_NativeGame2dEntityAnimator(value); }

NativeGame2dEntityTilemapTilesItem fromJson_NativeGame2dEntityTilemapTilesItem(const nlohmann::json& obj) {
    NativeGame2dEntityTilemapTilesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityTilemapTilesItem::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityTilemapTilesItem::kOmitted_y);
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityTilemapTilesItem::kOmitted_width);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityTilemapTilesItem::kOmitted_height);
            }
        }
        else if (key == "frame") {
            if (val.is_object()) {
                out.frame = fromJson_NativeGame2dEntitySpriteFrame(val);
            }
        }
        else if (key == "solid") {
            if (val.is_boolean()) {
                out.solid = val.get<bool>();
            }
        }
        else if (key == "oneWay") {
            if (val.is_boolean()) {
                out.oneWay = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dEntityTilemapTilesItem(const NativeGame2dEntityTilemapTilesItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dEntityTilemapTilesItem::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityTilemapTilesItem::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityTilemapTilesItem::kOmitted_width)) {
        obj["width"] = nlohmann::json(value.width);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityTilemapTilesItem::kOmitted_height)) {
        obj["height"] = nlohmann::json(value.height);
    }
    if (value.frame.has_value()) {
        obj["frame"] = toJson_NativeGame2dEntitySpriteFrame(*value.frame);
    }
    if (value.solid.has_value()) {
        obj["solid"] = nlohmann::json(*value.solid);
    }
    if (value.oneWay.has_value()) {
        obj["oneWay"] = nlohmann::json(*value.oneWay);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dEntityTilemapTilesItem& value) { return toJson_NativeGame2dEntityTilemapTilesItem(value); }

NativeGame2dEntityTilemap fromJson_NativeGame2dEntityTilemap(const nlohmann::json& obj) {
    NativeGame2dEntityTilemap out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dEntityTilemap::kOmitted_assetId);
            }
        }
        else if (key == "tiles") {
            if (val.is_array()) {
                out.tiles = [&]() { std::vector<NativeGame2dEntityTilemapTilesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dEntityTilemapTilesItem(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dEntityTilemap::kOmitted_tiles);
            }
        }
        else if (key == "layer") {
            if (val.is_number()) {
                out.layer = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dEntityTilemap::kOmitted_layer);
            }
        }
        else if (key == "solid") {
            if (val.is_boolean()) {
                out.solid = val.get<bool>();
            }
        }
        else if (key == "category") {
            if (val.is_number()) {
                out.category = detail::toInt64(val);
            }
        }
        else if (key == "mask") {
            if (val.is_number()) {
                out.mask = detail::toInt64(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dEntityTilemap(const NativeGame2dEntityTilemap& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dEntityTilemap::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityTilemap::kOmitted_tiles)) {
        obj["tiles"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.tiles)) { a.push_back(toJson_NativeGame2dEntityTilemapTilesItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame2dEntityTilemap::kOmitted_layer)) {
        obj["layer"] = nlohmann::json(value.layer);
    }
    if (value.solid.has_value()) {
        obj["solid"] = nlohmann::json(*value.solid);
    }
    if (value.category.has_value()) {
        obj["category"] = nlohmann::json(*value.category);
    }
    if (value.mask.has_value()) {
        obj["mask"] = nlohmann::json(*value.mask);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dEntityTilemap& value) { return toJson_NativeGame2dEntityTilemap(value); }

NativeGame2dEntityCamera2d fromJson_NativeGame2dEntityCamera2d(const nlohmann::json& obj) {
    NativeGame2dEntityCamera2d out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "zoom") {
            if (val.is_number()) {
                out.zoom = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityCamera2d::kOmitted_zoom);
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityCamera2d::kOmitted_width);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityCamera2d::kOmitted_height);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dEntityCamera2d(const NativeGame2dEntityCamera2d& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dEntityCamera2d::kOmitted_zoom)) {
        obj["zoom"] = nlohmann::json(value.zoom);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityCamera2d::kOmitted_width)) {
        obj["width"] = nlohmann::json(value.width);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityCamera2d::kOmitted_height)) {
        obj["height"] = nlohmann::json(value.height);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dEntityCamera2d& value) { return toJson_NativeGame2dEntityCamera2d(value); }

NativeGame2dEntityLight2d fromJson_NativeGame2dEntityLight2d(const nlohmann::json& obj) {
    NativeGame2dEntityLight2d out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dEntityLight2d::kOmitted_color);
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityLight2d::kOmitted_intensity);
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityLight2d::kOmitted_radius);
            }
        }
        else if (key == "falloff") {
            if (val.is_number()) {
                out.falloff = val.get<double>();
                out.omittedFields_.reset(NativeGame2dEntityLight2d::kOmitted_falloff);
            }
        }
        else if (key == "offset") {
            if (val.is_object()) {
                out.offset = fromJson_NativeGame2dEntityBody2dVelocity(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dEntityLight2d(const NativeGame2dEntityLight2d& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dEntityLight2d::kOmitted_color)) {
        obj["color"] = nlohmann::json(value.color);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityLight2d::kOmitted_intensity)) {
        obj["intensity"] = nlohmann::json(value.intensity);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityLight2d::kOmitted_radius)) {
        obj["radius"] = nlohmann::json(value.radius);
    }
    if (!value.omittedFields_.test(NativeGame2dEntityLight2d::kOmitted_falloff)) {
        obj["falloff"] = nlohmann::json(value.falloff);
    }
    if (value.offset.has_value()) {
        obj["offset"] = toJson_NativeGame2dEntityBody2dVelocity(*value.offset);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dEntityLight2d& value) { return toJson_NativeGame2dEntityLight2d(value); }

NativeGame2dEntity fromJson_NativeGame2dEntity(const nlohmann::json& obj) {
    NativeGame2dEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dEntity::kOmitted_id);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dEntity::kOmitted_name);
            }
        }
        else if (key == "parentId") {
            if (val.is_string()) {
                out.parentId = val.get<std::string>();
            }
        }
        else if (key == "prefabId") {
            if (val.is_string()) {
                out.prefabId = val.get<std::string>();
            }
        }
        else if (key == "prefabOverrides") {
            if (val.is_array()) {
                out.prefabOverrides = [&]() { std::vector<NativeGame2dPrefabOverride> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dPrefabOverride(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dEntity::kOmitted_prefabOverrides);
            }
        }
        else if (key == "transform") {
            if (val.is_object()) {
                out.transform = fromJson_NativeGame2dTransform(val);
                out.omittedFields_.reset(NativeGame2dEntity::kOmitted_transform);
            }
        }
        else if (key == "body2d") {
            if (val.is_object()) {
                out.body2d = fromJson_NativeGame2dEntityBody2d(val);
            }
        }
        else if (key == "collider2d") {
            if (val.is_object()) {
                out.collider2d = fromJson_NativeGame2dEntityCollider2d(val);
            }
        }
        else if (key == "sprite") {
            if (val.is_object()) {
                out.sprite = fromJson_NativeGame2dEntitySprite(val);
            }
        }
        else if (key == "animator") {
            if (val.is_object()) {
                out.animator = fromJson_NativeGame2dEntityAnimator(val);
            }
        }
        else if (key == "tilemap") {
            if (val.is_object()) {
                out.tilemap = fromJson_NativeGame2dEntityTilemap(val);
            }
        }
        else if (key == "camera2d") {
            if (val.is_object()) {
                out.camera2d = fromJson_NativeGame2dEntityCamera2d(val);
            }
        }
        else if (key == "light2d") {
            if (val.is_object()) {
                out.light2d = fromJson_NativeGame2dEntityLight2d(val);
            }
        }
        else if (key == "gameplay") {
            if (val.is_object()) {
                out.gameplay = fromJson_NativeGameGameplay(val);
            }
        }
        else if (key == "playerSpawn") {
            if (val.is_object()) {
                out.playerSpawn = fromJson_NativeGamePlayerSpawn(val);
            }
        }
        else if (key == "replication") {
            if (val.is_object()) {
                out.replication = fromJson_NativeGameReplication(val);
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
                out.omittedFields_.reset(NativeGame2dEntity::kOmitted_props);
            }
        }
        else if (key == "assetIds") {
            if (val.is_array()) {
                out.assetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(NativeGame2dEntity::kOmitted_assetIds);
            }
        }
        else if (key == "behaviors") {
            if (val.is_array()) {
                out.behaviors = [&]() { std::vector<NativeGameBehavior> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameBehavior(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dEntity::kOmitted_behaviors);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dEntity(const NativeGame2dEntity& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dEntity::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGame2dEntity::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (value.parentId.has_value()) {
        obj["parentId"] = nlohmann::json(*value.parentId);
    }
    if (value.prefabId.has_value()) {
        obj["prefabId"] = nlohmann::json(*value.prefabId);
    }
    if (!value.omittedFields_.test(NativeGame2dEntity::kOmitted_prefabOverrides)) {
        obj["prefabOverrides"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.prefabOverrides)) { a.push_back(toJson_NativeGame2dPrefabOverride(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame2dEntity::kOmitted_transform)) {
        obj["transform"] = toJson_NativeGame2dTransform(value.transform);
    }
    if (value.body2d.has_value()) {
        obj["body2d"] = toJson_NativeGame2dEntityBody2d(*value.body2d);
    }
    if (value.collider2d.has_value()) {
        obj["collider2d"] = toJson_NativeGame2dEntityCollider2d(*value.collider2d);
    }
    if (value.sprite.has_value()) {
        obj["sprite"] = toJson_NativeGame2dEntitySprite(*value.sprite);
    }
    if (value.animator.has_value()) {
        obj["animator"] = toJson_NativeGame2dEntityAnimator(*value.animator);
    }
    if (value.tilemap.has_value()) {
        obj["tilemap"] = toJson_NativeGame2dEntityTilemap(*value.tilemap);
    }
    if (value.camera2d.has_value()) {
        obj["camera2d"] = toJson_NativeGame2dEntityCamera2d(*value.camera2d);
    }
    if (value.light2d.has_value()) {
        obj["light2d"] = toJson_NativeGame2dEntityLight2d(*value.light2d);
    }
    if (value.gameplay.has_value()) {
        obj["gameplay"] = toJson_NativeGameGameplay(*value.gameplay);
    }
    if (value.playerSpawn.has_value()) {
        obj["playerSpawn"] = toJson_NativeGamePlayerSpawn(*value.playerSpawn);
    }
    if (value.replication.has_value()) {
        obj["replication"] = toJson_NativeGameReplication(*value.replication);
    }
    if (!value.omittedFields_.test(NativeGame2dEntity::kOmitted_props)) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.props)) { o[mk] = toJson(mv); } return o; }();
    }
    if (!value.omittedFields_.test(NativeGame2dEntity::kOmitted_assetIds)) {
        obj["assetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.assetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame2dEntity::kOmitted_behaviors)) {
        obj["behaviors"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.behaviors)) { a.push_back(toJson_NativeGameBehavior(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dEntity& value) { return toJson_NativeGame2dEntity(value); }

NativeGame2dVector fromJson_NativeGame2dVector(const nlohmann::json& obj) {
    NativeGame2dVector out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeGame2dVector::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeGame2dVector::kOmitted_y);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dVector(const NativeGame2dVector& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dVector::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGame2dVector::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dVector& value) { return toJson_NativeGame2dVector(value); }

NativeGame2dSceneLightingAmbient fromJson_NativeGame2dSceneLightingAmbient(const nlohmann::json& obj) {
    NativeGame2dSceneLightingAmbient out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dSceneLightingAmbient::kOmitted_color);
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(NativeGame2dSceneLightingAmbient::kOmitted_intensity);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dSceneLightingAmbient(const NativeGame2dSceneLightingAmbient& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dSceneLightingAmbient::kOmitted_color)) {
        obj["color"] = nlohmann::json(value.color);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneLightingAmbient::kOmitted_intensity)) {
        obj["intensity"] = nlohmann::json(value.intensity);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dSceneLightingAmbient& value) { return toJson_NativeGame2dSceneLightingAmbient(value); }

NativeGame2dSceneLightingPointsItem fromJson_NativeGame2dSceneLightingPointsItem(const nlohmann::json& obj) {
    NativeGame2dSceneLightingPointsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeGame2dSceneLightingPointsItem::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeGame2dSceneLightingPointsItem::kOmitted_y);
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dSceneLightingPointsItem::kOmitted_color);
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(NativeGame2dSceneLightingPointsItem::kOmitted_intensity);
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(NativeGame2dSceneLightingPointsItem::kOmitted_radius);
            }
        }
        else if (key == "falloff") {
            if (val.is_number()) {
                out.falloff = val.get<double>();
                out.omittedFields_.reset(NativeGame2dSceneLightingPointsItem::kOmitted_falloff);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dSceneLightingPointsItem(const NativeGame2dSceneLightingPointsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dSceneLightingPointsItem::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneLightingPointsItem::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneLightingPointsItem::kOmitted_color)) {
        obj["color"] = nlohmann::json(value.color);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneLightingPointsItem::kOmitted_intensity)) {
        obj["intensity"] = nlohmann::json(value.intensity);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneLightingPointsItem::kOmitted_radius)) {
        obj["radius"] = nlohmann::json(value.radius);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneLightingPointsItem::kOmitted_falloff)) {
        obj["falloff"] = nlohmann::json(value.falloff);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dSceneLightingPointsItem& value) { return toJson_NativeGame2dSceneLightingPointsItem(value); }

NativeGame2dSceneLighting fromJson_NativeGame2dSceneLighting(const nlohmann::json& obj) {
    NativeGame2dSceneLighting out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "required") {
            if (val.is_boolean()) {
                out.required = val.get<bool>();
            }
        }
        else if (key == "ambient") {
            if (val.is_object()) {
                out.ambient = fromJson_NativeGame2dSceneLightingAmbient(val);
                out.omittedFields_.reset(NativeGame2dSceneLighting::kOmitted_ambient);
            }
        }
        else if (key == "points") {
            if (val.is_array()) {
                out.points = [&]() { std::vector<NativeGame2dSceneLightingPointsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dSceneLightingPointsItem(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dSceneLighting::kOmitted_points);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dSceneLighting(const NativeGame2dSceneLighting& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.required.has_value()) {
        obj["required"] = nlohmann::json(*value.required);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneLighting::kOmitted_ambient)) {
        obj["ambient"] = toJson_NativeGame2dSceneLightingAmbient(value.ambient);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneLighting::kOmitted_points)) {
        obj["points"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.points)) { a.push_back(toJson_NativeGame2dSceneLightingPointsItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dSceneLighting& value) { return toJson_NativeGame2dSceneLighting(value); }

NativeGame2dSceneBackgroundsItemParallax fromJson_NativeGame2dSceneBackgroundsItemParallax(const nlohmann::json& obj) {
    NativeGame2dSceneBackgroundsItemParallax out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeGame2dSceneBackgroundsItemParallax::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeGame2dSceneBackgroundsItemParallax::kOmitted_y);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dSceneBackgroundsItemParallax(const NativeGame2dSceneBackgroundsItemParallax& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dSceneBackgroundsItemParallax::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneBackgroundsItemParallax::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dSceneBackgroundsItemParallax& value) { return toJson_NativeGame2dSceneBackgroundsItemParallax(value); }

NativeGame2dSceneBackgroundsItem fromJson_NativeGame2dSceneBackgroundsItem(const nlohmann::json& obj) {
    NativeGame2dSceneBackgroundsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dSceneBackgroundsItem::kOmitted_id);
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dSceneBackgroundsItem::kOmitted_assetId);
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(NativeGame2dSceneBackgroundsItem::kOmitted_width);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(NativeGame2dSceneBackgroundsItem::kOmitted_height);
            }
        }
        else if (key == "layer") {
            if (val.is_number()) {
                out.layer = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dSceneBackgroundsItem::kOmitted_layer);
            }
        }
        else if (key == "origin") {
            if (val.is_object()) {
                out.origin = fromJson_NativeGame2dEntityBody2dVelocity(val);
                out.omittedFields_.reset(NativeGame2dSceneBackgroundsItem::kOmitted_origin);
            }
        }
        else if (key == "parallax") {
            if (val.is_object()) {
                out.parallax = fromJson_NativeGame2dSceneBackgroundsItemParallax(val);
                out.omittedFields_.reset(NativeGame2dSceneBackgroundsItem::kOmitted_parallax);
            }
        }
        else if (key == "scrollRate") {
            if (val.is_object()) {
                out.scrollRate = fromJson_NativeGame2dEntityBody2dVelocity(val);
                out.omittedFields_.reset(NativeGame2dSceneBackgroundsItem::kOmitted_scrollRate);
            }
        }
        else if (key == "mode") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGame2dSceneBackgroundsItemMode(val.get_ref<const std::string&>())) {
                    out.mode = *parsed;
                    out.omittedFields_.reset(NativeGame2dSceneBackgroundsItem::kOmitted_mode);
                }
            }
        }
        else if (key == "frame") {
            if (val.is_object()) {
                out.frame = fromJson_NativeGame2dEntitySpriteFrame(val);
            }
        }
        else if (key == "sampling") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGame2dSceneBackgroundsItemSampling(val.get_ref<const std::string&>())) {
                    out.sampling = *parsed;
                }
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dSceneBackgroundsItem(const NativeGame2dSceneBackgroundsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dSceneBackgroundsItem::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneBackgroundsItem::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneBackgroundsItem::kOmitted_width)) {
        obj["width"] = nlohmann::json(value.width);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneBackgroundsItem::kOmitted_height)) {
        obj["height"] = nlohmann::json(value.height);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneBackgroundsItem::kOmitted_layer)) {
        obj["layer"] = nlohmann::json(value.layer);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneBackgroundsItem::kOmitted_origin)) {
        obj["origin"] = toJson_NativeGame2dEntityBody2dVelocity(value.origin);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneBackgroundsItem::kOmitted_parallax)) {
        obj["parallax"] = toJson_NativeGame2dSceneBackgroundsItemParallax(value.parallax);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneBackgroundsItem::kOmitted_scrollRate)) {
        obj["scrollRate"] = toJson_NativeGame2dEntityBody2dVelocity(value.scrollRate);
    }
    if (!value.omittedFields_.test(NativeGame2dSceneBackgroundsItem::kOmitted_mode)) {
        obj["mode"] = nlohmann::json(std::string(toJsonString(value.mode)));
    }
    if (value.frame.has_value()) {
        obj["frame"] = toJson_NativeGame2dEntitySpriteFrame(*value.frame);
    }
    if (value.sampling.has_value()) {
        obj["sampling"] = nlohmann::json(std::string(toJsonString(*value.sampling)));
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dSceneBackgroundsItem& value) { return toJson_NativeGame2dSceneBackgroundsItem(value); }

NativeGame2dScene fromJson_NativeGame2dScene(const nlohmann::json& obj) {
    NativeGame2dScene out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScene::kOmitted_id);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScene::kOmitted_name);
            }
        }
        else if (key == "entities") {
            if (val.is_array()) {
                out.entities = [&]() { std::vector<NativeGame2dEntity> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dEntity(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dScene::kOmitted_entities);
            }
        }
        else if (key == "gravity") {
            if (val.is_object()) {
                out.gravity = fromJson_NativeGame2dVector(val);
            }
        }
        else if (key == "lighting") {
            if (val.is_object()) {
                out.lighting = fromJson_NativeGame2dSceneLighting(val);
            }
        }
        else if (key == "backgrounds") {
            if (val.is_array()) {
                out.backgrounds = [&]() { std::vector<NativeGame2dSceneBackgroundsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dSceneBackgroundsItem(el)); } return v; }();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dScene(const NativeGame2dScene& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dScene::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGame2dScene::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(NativeGame2dScene::kOmitted_entities)) {
        obj["entities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.entities)) { a.push_back(toJson_NativeGame2dEntity(el)); } return a; }();
    }
    if (value.gravity.has_value()) {
        obj["gravity"] = toJson_NativeGame2dVector(*value.gravity);
    }
    if (value.lighting.has_value()) {
        obj["lighting"] = toJson_NativeGame2dSceneLighting(*value.lighting);
    }
    if (value.backgrounds.has_value()) {
        obj["backgrounds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*value.backgrounds)) { a.push_back(toJson_NativeGame2dSceneBackgroundsItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dScene& value) { return toJson_NativeGame2dScene(value); }

NativeGame2dPrefab fromJson_NativeGame2dPrefab(const nlohmann::json& obj) {
    NativeGame2dPrefab out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dPrefab::kOmitted_id);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dPrefab::kOmitted_name);
            }
        }
        else if (key == "entities") {
            if (val.is_array()) {
                out.entities = [&]() { std::vector<NativeGame2dEntity> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dEntity(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dPrefab::kOmitted_entities);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dPrefab(const NativeGame2dPrefab& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dPrefab::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGame2dPrefab::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (!value.omittedFields_.test(NativeGame2dPrefab::kOmitted_entities)) {
        obj["entities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.entities)) { a.push_back(toJson_NativeGame2dEntity(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dPrefab& value) { return toJson_NativeGame2dPrefab(value); }

NativeGame2dAssetPivot fromJson_NativeGame2dAssetPivot(const nlohmann::json& obj) {
    NativeGame2dAssetPivot out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeGame2dAssetPivot::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeGame2dAssetPivot::kOmitted_y);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dAssetPivot(const NativeGame2dAssetPivot& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dAssetPivot::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGame2dAssetPivot::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dAssetPivot& value) { return toJson_NativeGame2dAssetPivot(value); }

NativeGame2dAssetTrim fromJson_NativeGame2dAssetTrim(const nlohmann::json& obj) {
    NativeGame2dAssetTrim out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "sourceWidth") {
            if (val.is_number()) {
                out.sourceWidth = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dAssetTrim::kOmitted_sourceWidth);
            }
        }
        else if (key == "sourceHeight") {
            if (val.is_number()) {
                out.sourceHeight = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dAssetTrim::kOmitted_sourceHeight);
            }
        }
        else if (key == "x") {
            if (val.is_number()) {
                out.x = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dAssetTrim::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dAssetTrim::kOmitted_y);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dAssetTrim(const NativeGame2dAssetTrim& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dAssetTrim::kOmitted_sourceWidth)) {
        obj["sourceWidth"] = nlohmann::json(value.sourceWidth);
    }
    if (!value.omittedFields_.test(NativeGame2dAssetTrim::kOmitted_sourceHeight)) {
        obj["sourceHeight"] = nlohmann::json(value.sourceHeight);
    }
    if (!value.omittedFields_.test(NativeGame2dAssetTrim::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeGame2dAssetTrim::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dAssetTrim& value) { return toJson_NativeGame2dAssetTrim(value); }

NativeGame2dAsset fromJson_NativeGame2dAsset(const nlohmann::json& obj) {
    NativeGame2dAsset out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dAsset::kOmitted_id);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameAssetKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(NativeGame2dAsset::kOmitted_kind);
                }
            }
        }
        else if (key == "digest") {
            if (val.is_string()) {
                out.digest = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dAsset::kOmitted_digest);
            }
        }
        else if (key == "path") {
            if (val.is_string()) {
                out.path = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dAsset::kOmitted_path);
            }
        }
        else if (key == "size") {
            if (val.is_number()) {
                out.size = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dAsset::kOmitted_size);
            }
        }
        else if (key == "dependencies") {
            if (val.is_array()) {
                out.dependencies = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(NativeGame2dAsset::kOmitted_dependencies);
            }
        }
        else if (key == "importSettings") {
            if (val.is_object()) {
                out.importSettings = fromJson_NativeGameAssetImportSettings(val);
            }
        }
        else if (key == "sampling") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGame2dAssetSampling(val.get_ref<const std::string&>())) {
                    out.sampling = *parsed;
                }
            }
        }
        else if (key == "pivot") {
            if (val.is_object()) {
                out.pivot = fromJson_NativeGame2dAssetPivot(val);
            }
        }
        else if (key == "trim") {
            if (val.is_object()) {
                out.trim = fromJson_NativeGame2dAssetTrim(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dAsset(const NativeGame2dAsset& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dAsset::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGame2dAsset::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(value.kind)));
    }
    if (!value.omittedFields_.test(NativeGame2dAsset::kOmitted_digest)) {
        obj["digest"] = nlohmann::json(value.digest);
    }
    if (!value.omittedFields_.test(NativeGame2dAsset::kOmitted_path)) {
        obj["path"] = nlohmann::json(value.path);
    }
    if (!value.omittedFields_.test(NativeGame2dAsset::kOmitted_size)) {
        obj["size"] = nlohmann::json(value.size);
    }
    if (!value.omittedFields_.test(NativeGame2dAsset::kOmitted_dependencies)) {
        obj["dependencies"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.dependencies)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (value.importSettings.has_value()) {
        obj["importSettings"] = toJson_NativeGameAssetImportSettings(*value.importSettings);
    }
    if (value.sampling.has_value()) {
        obj["sampling"] = nlohmann::json(std::string(toJsonString(*value.sampling)));
    }
    if (value.pivot.has_value()) {
        obj["pivot"] = toJson_NativeGame2dAssetPivot(*value.pivot);
    }
    if (value.trim.has_value()) {
        obj["trim"] = toJson_NativeGame2dAssetTrim(*value.trim);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dAsset& value) { return toJson_NativeGame2dAsset(value); }

NativeGame2dDocument fromJson_NativeGame2dDocument(const nlohmann::json& obj) {
    NativeGame2dDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schemaVersion") {
            if (val.is_number()) {
                out.schemaVersion = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_schemaVersion);
            }
        }
        else if (key == "engine") {
            if (val.is_string()) {
                out.engine = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_engine);
            }
        }
        else if (key == "dimension") {
            if (val.is_string()) {
                out.dimension = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_dimension);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_id);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_title);
            }
        }
        else if (key == "revision") {
            if (val.is_number()) {
                out.revision = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_revision);
            }
        }
        else if (key == "initialSceneId") {
            if (val.is_string()) {
                out.initialSceneId = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_initialSceneId);
            }
        }
        else if (key == "scenes") {
            if (val.is_array()) {
                out.scenes = [&]() { std::vector<NativeGame2dScene> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dScene(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_scenes);
            }
        }
        else if (key == "prefabs") {
            if (val.is_array()) {
                out.prefabs = [&]() { std::vector<NativeGame2dPrefab> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dPrefab(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_prefabs);
            }
        }
        else if (key == "scripts") {
            if (val.is_array()) {
                out.scripts = [&]() { std::vector<NativeGameScript> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameScript(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_scripts);
            }
        }
        else if (key == "assets") {
            if (val.is_array()) {
                out.assets = [&]() { std::vector<NativeGame2dAsset> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dAsset(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_assets);
            }
        }
        else if (key == "inputActions") {
            if (val.is_array()) {
                out.inputActions = [&]() { std::vector<NativeGameInputAction> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameInputAction(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_inputActions);
            }
        }
        else if (key == "hud") {
            if (val.is_array()) {
                out.hud = [&]() { std::vector<NativeGameHudWidget> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameHudWidget(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_hud);
            }
        }
        else if (key == "multiplayer") {
            if (val.is_object()) {
                out.multiplayer = fromJson_NativeGameMultiplayerConfig(val);
            }
        }
        else if (key == "touchControls") {
            if (val.is_object()) {
                out.touchControls = fromJson_NativeGameTouchControls(val);
            }
        }
        else if (key == "gravity") {
            if (val.is_object()) {
                out.gravity = fromJson_NativeGame2dVector(val);
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_gravity);
            }
        }
        else if (key == "healthEntityId") {
            if (val.is_string()) {
                out.healthEntityId = val.get<std::string>();
            }
        }
        else if (key == "camera2d") {
            if (val.is_object()) {
                out.camera2d = fromJson_NativeGame2dEntityCamera2d(val);
            }
        }
        else if (key == "lighting") {
            if (val.is_object()) {
                out.lighting = fromJson_NativeGame2dSceneLighting(val);
            }
        }
        else if (key == "backgrounds") {
            if (val.is_array()) {
                out.backgrounds = [&]() { std::vector<NativeGame2dSceneBackgroundsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dSceneBackgroundsItem(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dDocument::kOmitted_backgrounds);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dDocument(const NativeGame2dDocument& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_schemaVersion)) {
        obj["schemaVersion"] = nlohmann::json(value.schemaVersion);
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_engine)) {
        obj["engine"] = nlohmann::json(value.engine);
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_dimension)) {
        obj["dimension"] = nlohmann::json(value.dimension);
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_title)) {
        obj["title"] = nlohmann::json(value.title);
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_revision)) {
        obj["revision"] = nlohmann::json(value.revision);
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_initialSceneId)) {
        obj["initialSceneId"] = nlohmann::json(value.initialSceneId);
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_scenes)) {
        obj["scenes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.scenes)) { a.push_back(toJson_NativeGame2dScene(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_prefabs)) {
        obj["prefabs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.prefabs)) { a.push_back(toJson_NativeGame2dPrefab(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_scripts)) {
        obj["scripts"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.scripts)) { a.push_back(toJson_NativeGameScript(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_assets)) {
        obj["assets"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.assets)) { a.push_back(toJson_NativeGame2dAsset(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_inputActions)) {
        obj["inputActions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.inputActions)) { a.push_back(toJson_NativeGameInputAction(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_hud)) {
        obj["hud"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.hud)) { a.push_back(toJson_NativeGameHudWidget(el)); } return a; }();
    }
    if (value.multiplayer.has_value()) {
        obj["multiplayer"] = toJson_NativeGameMultiplayerConfig(*value.multiplayer);
    }
    if (value.touchControls.has_value()) {
        obj["touchControls"] = toJson_NativeGameTouchControls(*value.touchControls);
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_gravity)) {
        obj["gravity"] = toJson_NativeGame2dVector(value.gravity);
    }
    if (value.healthEntityId.has_value()) {
        obj["healthEntityId"] = nlohmann::json(*value.healthEntityId);
    }
    if (value.camera2d.has_value()) {
        obj["camera2d"] = toJson_NativeGame2dEntityCamera2d(*value.camera2d);
    }
    if (value.lighting.has_value()) {
        obj["lighting"] = toJson_NativeGame2dSceneLighting(*value.lighting);
    }
    if (!value.omittedFields_.test(NativeGame2dDocument::kOmitted_backgrounds)) {
        obj["backgrounds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.backgrounds)) { a.push_back(toJson_NativeGame2dSceneBackgroundsItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dDocument& value) { return toJson_NativeGame2dDocument(value); }

NativeGameDocument fromJson_NativeGameDocument(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("dimension");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "3d") {
                return fromJson_NativeGame3dDocument(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "2d") {
                return fromJson_NativeGame2dDocument(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameDocument(const NativeGameDocument& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGame3dDocument>) {
            return toJson_NativeGame3dDocument(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dDocument>) {
            return toJson_NativeGame2dDocument(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameDocument& val) { return toJson_NativeGameDocument(val); }

NativeGameScriptCommandSpawn fromJson_NativeGameScriptCommandSpawn(const nlohmann::json& obj) {
    NativeGameScriptCommandSpawn out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandSpawn::kOmitted_kind);
            }
        }
        else if (key == "entity") {
            if (val.is_object()) {
                out.entity = fromJson_NativeGameEntity(val);
                out.omittedFields_.reset(NativeGameScriptCommandSpawn::kOmitted_entity);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandSpawn(const NativeGameScriptCommandSpawn& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandSpawn::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandSpawn::kOmitted_entity)) {
        obj["entity"] = toJson_NativeGameEntity(value.entity);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandSpawn& value) { return toJson_NativeGameScriptCommandSpawn(value); }

NativeGameScriptCommandDespawn fromJson_NativeGameScriptCommandDespawn(const nlohmann::json& obj) {
    NativeGameScriptCommandDespawn out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandDespawn::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandDespawn(const NativeGameScriptCommandDespawn& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandDespawn::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandDespawn& value) { return toJson_NativeGameScriptCommandDespawn(value); }

NativeGameScriptCommandSetPosition fromJson_NativeGameScriptCommandSetPosition(const nlohmann::json& obj) {
    NativeGameScriptCommandSetPosition out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandSetPosition::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "position") {
            if ((val.is_array() && val.size() == 3)) {
                out.position = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameScriptCommandSetPosition::kOmitted_position);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandSetPosition(const NativeGameScriptCommandSetPosition& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandSetPosition::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandSetPosition::kOmitted_position)) {
        obj["position"] = [&]() { const auto& tup = (value.position); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandSetPosition& value) { return toJson_NativeGameScriptCommandSetPosition(value); }

NativeGameScriptCommandSetVelocity fromJson_NativeGameScriptCommandSetVelocity(const nlohmann::json& obj) {
    NativeGameScriptCommandSetVelocity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandSetVelocity::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "velocity") {
            if ((val.is_array() && val.size() == 3)) {
                out.velocity = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameScriptCommandSetVelocity::kOmitted_velocity);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandSetVelocity(const NativeGameScriptCommandSetVelocity& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandSetVelocity::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandSetVelocity::kOmitted_velocity)) {
        obj["velocity"] = [&]() { const auto& tup = (value.velocity); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandSetVelocity& value) { return toJson_NativeGameScriptCommandSetVelocity(value); }

NativeGameScriptCommandApplyImpulse fromJson_NativeGameScriptCommandApplyImpulse(const nlohmann::json& obj) {
    NativeGameScriptCommandApplyImpulse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandApplyImpulse::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "impulse") {
            if ((val.is_array() && val.size() == 3)) {
                out.impulse = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameScriptCommandApplyImpulse::kOmitted_impulse);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandApplyImpulse(const NativeGameScriptCommandApplyImpulse& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandApplyImpulse::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandApplyImpulse::kOmitted_impulse)) {
        obj["impulse"] = [&]() { const auto& tup = (value.impulse); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandApplyImpulse& value) { return toJson_NativeGameScriptCommandApplyImpulse(value); }

NativeGameScriptCommandMove fromJson_NativeGameScriptCommandMove(const nlohmann::json& obj) {
    NativeGameScriptCommandMove out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandMove::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "direction") {
            if ((val.is_array() && val.size() == 3)) {
                out.direction = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameScriptCommandMove::kOmitted_direction);
            }
        }
        else if (key == "jump") {
            if (val.is_boolean()) {
                out.jump = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandMove(const NativeGameScriptCommandMove& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandMove::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandMove::kOmitted_direction)) {
        obj["direction"] = [&]() { const auto& tup = (value.direction); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (value.jump.has_value()) {
        obj["jump"] = nlohmann::json(*value.jump);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandMove& value) { return toJson_NativeGameScriptCommandMove(value); }

NativeGameScriptCommandEmit fromJson_NativeGameScriptCommandEmit(const nlohmann::json& obj) {
    NativeGameScriptCommandEmit out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandEmit::kOmitted_kind);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandEmit::kOmitted_name);
            }
        }
        else if (key == "data") {
            out.data = fromJson_OpaqueJson(val);
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandEmit(const NativeGameScriptCommandEmit& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandEmit::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandEmit::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (value.data.has_value()) {
        obj["data"] = toJson(*value.data);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandEmit& value) { return toJson_NativeGameScriptCommandEmit(value); }

NativeGameScriptCommandQuery fromJson_NativeGameScriptCommandQuery(const nlohmann::json& obj) {
    NativeGameScriptCommandQuery out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandQuery::kOmitted_kind);
            }
        }
        else if (key == "queryId") {
            if (val.is_string()) {
                out.queryId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandQuery::kOmitted_queryId);
            }
        }
        else if (key == "origin") {
            if ((val.is_array() && val.size() == 3)) {
                out.origin = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameScriptCommandQuery::kOmitted_origin);
            }
        }
        else if (key == "direction") {
            if ((val.is_array() && val.size() == 3)) {
                out.direction = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameScriptCommandQuery::kOmitted_direction);
            }
        }
        else if (key == "maxDistance") {
            if (val.is_number()) {
                out.maxDistance = val.get<double>();
                out.omittedFields_.reset(NativeGameScriptCommandQuery::kOmitted_maxDistance);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandQuery(const NativeGameScriptCommandQuery& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandQuery::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandQuery::kOmitted_queryId)) {
        obj["queryId"] = nlohmann::json(value.queryId);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandQuery::kOmitted_origin)) {
        obj["origin"] = [&]() { const auto& tup = (value.origin); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandQuery::kOmitted_direction)) {
        obj["direction"] = [&]() { const auto& tup = (value.direction); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandQuery::kOmitted_maxDistance)) {
        obj["maxDistance"] = nlohmann::json(value.maxDistance);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandQuery& value) { return toJson_NativeGameScriptCommandQuery(value); }

NativeGameScriptCommandScore fromJson_NativeGameScriptCommandScore(const nlohmann::json& obj) {
    NativeGameScriptCommandScore out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandScore::kOmitted_kind);
            }
        }
        else if (key == "amount") {
            if (val.is_number()) {
                out.amount = val.get<double>();
                out.omittedFields_.reset(NativeGameScriptCommandScore::kOmitted_amount);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandScore(const NativeGameScriptCommandScore& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandScore::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandScore::kOmitted_amount)) {
        obj["amount"] = nlohmann::json(value.amount);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandScore& value) { return toJson_NativeGameScriptCommandScore(value); }

NativeGameScriptCommandHealth fromJson_NativeGameScriptCommandHealth(const nlohmann::json& obj) {
    NativeGameScriptCommandHealth out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandHealth::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "amount") {
            if (val.is_number()) {
                out.amount = val.get<double>();
                out.omittedFields_.reset(NativeGameScriptCommandHealth::kOmitted_amount);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandHealth(const NativeGameScriptCommandHealth& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandHealth::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandHealth::kOmitted_amount)) {
        obj["amount"] = nlohmann::json(value.amount);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandHealth& value) { return toJson_NativeGameScriptCommandHealth(value); }

NativeGameScriptCommandTransition fromJson_NativeGameScriptCommandTransition(const nlohmann::json& obj) {
    NativeGameScriptCommandTransition out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandTransition::kOmitted_kind);
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandTransition::kOmitted_sceneId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandTransition(const NativeGameScriptCommandTransition& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandTransition::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandTransition::kOmitted_sceneId)) {
        obj["sceneId"] = nlohmann::json(value.sceneId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandTransition& value) { return toJson_NativeGameScriptCommandTransition(value); }

NativeGameScriptCommandAudio fromJson_NativeGameScriptCommandAudio(const nlohmann::json& obj) {
    NativeGameScriptCommandAudio out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandAudio::kOmitted_kind);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandAudio::kOmitted_assetId);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "volume") {
            if (val.is_number()) {
                out.volume = val.get<double>();
                out.omittedFields_.reset(NativeGameScriptCommandAudio::kOmitted_volume);
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(NativeGameScriptCommandAudio::kOmitted_loop);
            }
        }
        else if (key == "bus") {
            if (val.is_string()) {
                out.bus = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandAudio::kOmitted_bus);
            }
        }
        else if (key == "music") {
            if (val.is_boolean()) {
                out.music = val.get<bool>();
                out.omittedFields_.reset(NativeGameScriptCommandAudio::kOmitted_music);
            }
        }
        else if (key == "position") {
            if ((val.is_array() && val.size() == 3)) {
                out.position = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandAudio(const NativeGameScriptCommandAudio& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandAudio::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.id.has_value()) {
        obj["id"] = nlohmann::json(*value.id);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandAudio::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandAudio::kOmitted_volume)) {
        obj["volume"] = nlohmann::json(value.volume);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandAudio::kOmitted_loop)) {
        obj["loop"] = nlohmann::json(value.loop);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandAudio::kOmitted_bus)) {
        obj["bus"] = nlohmann::json(value.bus);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandAudio::kOmitted_music)) {
        obj["music"] = nlohmann::json(value.music);
    }
    if (value.position.has_value()) {
        obj["position"] = [&]() { const auto& tup = (*value.position); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandAudio& value) { return toJson_NativeGameScriptCommandAudio(value); }

NativeGameScriptCommandStopAudio fromJson_NativeGameScriptCommandStopAudio(const nlohmann::json& obj) {
    NativeGameScriptCommandStopAudio out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandStopAudio::kOmitted_kind);
            }
        }
        else if (key == "voiceId") {
            if (val.is_string()) {
                out.voiceId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandStopAudio::kOmitted_voiceId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandStopAudio(const NativeGameScriptCommandStopAudio& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandStopAudio::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandStopAudio::kOmitted_voiceId)) {
        obj["voiceId"] = nlohmann::json(value.voiceId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandStopAudio& value) { return toJson_NativeGameScriptCommandStopAudio(value); }

NativeGameScriptCommandParticles fromJson_NativeGameScriptCommandParticles(const nlohmann::json& obj) {
    NativeGameScriptCommandParticles out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandParticles::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameScriptCommandParticles::kOmitted_count);
            }
        }
        else if (key == "position") {
            if ((val.is_array() && val.size() == 3)) {
                out.position = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandParticles(const NativeGameScriptCommandParticles& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandParticles::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandParticles::kOmitted_count)) {
        obj["count"] = nlohmann::json(value.count);
    }
    if (value.position.has_value()) {
        obj["position"] = [&]() { const auto& tup = (*value.position); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandParticles& value) { return toJson_NativeGameScriptCommandParticles(value); }

NativeSaveCommand fromJson_NativeSaveCommand(const nlohmann::json& obj) {
    NativeSaveCommand out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeSaveCommand::kOmitted_kind);
            }
        }
        else if (key == "scope") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeSaveScope(val.get_ref<const std::string&>())) {
                    out.scope = *parsed;
                    out.omittedFields_.reset(NativeSaveCommand::kOmitted_scope);
                }
            }
        }
        else if (key == "slot") {
            if (val.is_string()) {
                out.slot = val.get<std::string>();
                out.omittedFields_.reset(NativeSaveCommand::kOmitted_slot);
            }
        }
        else if (key == "data") {
            if (val.is_object()) {
                out.data = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
                out.omittedFields_.reset(NativeSaveCommand::kOmitted_data);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeSaveCommand(const NativeSaveCommand& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeSaveCommand::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeSaveCommand::kOmitted_scope)) {
        obj["scope"] = nlohmann::json(std::string(toJsonString(value.scope)));
    }
    if (!value.omittedFields_.test(NativeSaveCommand::kOmitted_slot)) {
        obj["slot"] = nlohmann::json(value.slot);
    }
    if (!value.omittedFields_.test(NativeSaveCommand::kOmitted_data)) {
        obj["data"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.data)) { o[mk] = toJson(mv); } return o; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeSaveCommand& value) { return toJson_NativeSaveCommand(value); }

NativeLoadCommand fromJson_NativeLoadCommand(const nlohmann::json& obj) {
    NativeLoadCommand out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeLoadCommand::kOmitted_kind);
            }
        }
        else if (key == "scope") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeSaveScope(val.get_ref<const std::string&>())) {
                    out.scope = *parsed;
                    out.omittedFields_.reset(NativeLoadCommand::kOmitted_scope);
                }
            }
        }
        else if (key == "slot") {
            if (val.is_string()) {
                out.slot = val.get<std::string>();
                out.omittedFields_.reset(NativeLoadCommand::kOmitted_slot);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeLoadCommand(const NativeLoadCommand& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeLoadCommand::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeLoadCommand::kOmitted_scope)) {
        obj["scope"] = nlohmann::json(std::string(toJsonString(value.scope)));
    }
    if (!value.omittedFields_.test(NativeLoadCommand::kOmitted_slot)) {
        obj["slot"] = nlohmann::json(value.slot);
    }
    return obj;
}

nlohmann::json toJson(const NativeLoadCommand& value) { return toJson_NativeLoadCommand(value); }

NativeGameScriptCommandUi fromJson_NativeGameScriptCommandUi(const nlohmann::json& obj) {
    NativeGameScriptCommandUi out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandUi::kOmitted_kind);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandUi::kOmitted_id);
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
            }
        }
        else if (key == "value") {
            if (val.is_number()) {
                out.value = val.get<double>();
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
            }
        }
        else if (key == "visible") {
            if (val.is_boolean()) {
                out.visible = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandUi(const NativeGameScriptCommandUi& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandUi::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandUi::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.text.has_value()) {
        obj["text"] = nlohmann::json(*value.text);
    }
    if (value.value.has_value()) {
        obj["value"] = nlohmann::json(*value.value);
    }
    if (value.max.has_value()) {
        obj["max"] = nlohmann::json(*value.max);
    }
    if (value.visible.has_value()) {
        obj["visible"] = nlohmann::json(*value.visible);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandUi& value) { return toJson_NativeGameScriptCommandUi(value); }

NativeGameScriptCommandEmitParticles fromJson_NativeGameScriptCommandEmitParticles(const nlohmann::json& obj) {
    NativeGameScriptCommandEmitParticles out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandEmitParticles::kOmitted_kind);
            }
        }
        else if (key == "emitter") {
            if (val.is_string()) {
                out.emitter = val.get<std::string>();
            }
        }
        else if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandEmitParticles(const NativeGameScriptCommandEmitParticles& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandEmitParticles::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.emitter.has_value()) {
        obj["emitter"] = nlohmann::json(*value.emitter);
    }
    if (value.count.has_value()) {
        obj["count"] = nlohmann::json(*value.count);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandEmitParticles& value) { return toJson_NativeGameScriptCommandEmitParticles(value); }

NativeGameScriptCommandSetVisual fromJson_NativeGameScriptCommandSetVisual(const nlohmann::json& obj) {
    NativeGameScriptCommandSetVisual out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameScriptCommandSetVisual::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "rotation") {
            if ((val.is_array() && val.size() == 4)) {
                out.rotation = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(NativeGameScriptCommandSetVisual::kOmitted_rotation);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameScriptCommandSetVisual(const NativeGameScriptCommandSetVisual& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameScriptCommandSetVisual::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGameScriptCommandSetVisual::kOmitted_rotation)) {
        obj["rotation"] = [&]() { const auto& tup = (value.rotation); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameScriptCommandSetVisual& value) { return toJson_NativeGameScriptCommandSetVisual(value); }

NativeGameScriptCommand fromJson_NativeGameScriptCommand(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "spawn") {
                return fromJson_NativeGameScriptCommandSpawn(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "despawn") {
                return fromJson_NativeGameScriptCommandDespawn(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setPosition") {
                return fromJson_NativeGameScriptCommandSetPosition(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setVelocity") {
                return fromJson_NativeGameScriptCommandSetVelocity(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "applyImpulse") {
                return fromJson_NativeGameScriptCommandApplyImpulse(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "move") {
                return fromJson_NativeGameScriptCommandMove(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "emit") {
                return fromJson_NativeGameScriptCommandEmit(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "query") {
                return fromJson_NativeGameScriptCommandQuery(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "score") {
                return fromJson_NativeGameScriptCommandScore(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "health") {
                return fromJson_NativeGameScriptCommandHealth(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "transition") {
                return fromJson_NativeGameScriptCommandTransition(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "audio") {
                return fromJson_NativeGameScriptCommandAudio(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "stopAudio") {
                return fromJson_NativeGameScriptCommandStopAudio(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "particles") {
                return fromJson_NativeGameScriptCommandParticles(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "save") {
                return fromJson_NativeSaveCommand(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "load") {
                return fromJson_NativeLoadCommand(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "ui") {
                return fromJson_NativeGameScriptCommandUi(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "emitParticles") {
                return fromJson_NativeGameScriptCommandEmitParticles(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setVisual") {
                return fromJson_NativeGameScriptCommandSetVisual(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameScriptCommand(const NativeGameScriptCommand& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameScriptCommandSpawn>) {
            return toJson_NativeGameScriptCommandSpawn(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandDespawn>) {
            return toJson_NativeGameScriptCommandDespawn(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandSetPosition>) {
            return toJson_NativeGameScriptCommandSetPosition(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandSetVelocity>) {
            return toJson_NativeGameScriptCommandSetVelocity(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandApplyImpulse>) {
            return toJson_NativeGameScriptCommandApplyImpulse(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandMove>) {
            return toJson_NativeGameScriptCommandMove(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandEmit>) {
            return toJson_NativeGameScriptCommandEmit(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandQuery>) {
            return toJson_NativeGameScriptCommandQuery(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandScore>) {
            return toJson_NativeGameScriptCommandScore(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandHealth>) {
            return toJson_NativeGameScriptCommandHealth(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandTransition>) {
            return toJson_NativeGameScriptCommandTransition(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandAudio>) {
            return toJson_NativeGameScriptCommandAudio(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandStopAudio>) {
            return toJson_NativeGameScriptCommandStopAudio(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandParticles>) {
            return toJson_NativeGameScriptCommandParticles(item);
        }
        else if constexpr (std::is_same_v<T, NativeSaveCommand>) {
            return toJson_NativeSaveCommand(item);
        }
        else if constexpr (std::is_same_v<T, NativeLoadCommand>) {
            return toJson_NativeLoadCommand(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandUi>) {
            return toJson_NativeGameScriptCommandUi(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandEmitParticles>) {
            return toJson_NativeGameScriptCommandEmitParticles(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandSetVisual>) {
            return toJson_NativeGameScriptCommandSetVisual(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameScriptCommand& val) { return toJson_NativeGameScriptCommand(val); }

NativeGame2dScriptCommandSpawn fromJson_NativeGame2dScriptCommandSpawn(const nlohmann::json& obj) {
    NativeGame2dScriptCommandSpawn out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScriptCommandSpawn::kOmitted_kind);
            }
        }
        else if (key == "entity") {
            if (val.is_object()) {
                out.entity = fromJson_NativeGame2dEntity(val);
                out.omittedFields_.reset(NativeGame2dScriptCommandSpawn::kOmitted_entity);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dScriptCommandSpawn(const NativeGame2dScriptCommandSpawn& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dScriptCommandSpawn::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandSpawn::kOmitted_entity)) {
        obj["entity"] = toJson_NativeGame2dEntity(value.entity);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dScriptCommandSpawn& value) { return toJson_NativeGame2dScriptCommandSpawn(value); }

NativeGame2dScriptCommandPlayAnimation fromJson_NativeGame2dScriptCommandPlayAnimation(const nlohmann::json& obj) {
    NativeGame2dScriptCommandPlayAnimation out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScriptCommandPlayAnimation::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "clip") {
            if (val.is_string()) {
                out.clip = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScriptCommandPlayAnimation::kOmitted_clip);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dScriptCommandPlayAnimation(const NativeGame2dScriptCommandPlayAnimation& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dScriptCommandPlayAnimation::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandPlayAnimation::kOmitted_clip)) {
        obj["clip"] = nlohmann::json(value.clip);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dScriptCommandPlayAnimation& value) { return toJson_NativeGame2dScriptCommandPlayAnimation(value); }

NativeGame2dVisualOverride fromJson_NativeGame2dVisualOverride(const nlohmann::json& obj) {
    NativeGame2dVisualOverride out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "frame") {
            if (val.is_object()) {
                out.frame = fromJson_NativeGame2dEntitySpriteFrame(val);
            }
        }
        else if (key == "tint") {
            if (val.is_string()) {
                out.tint = val.get<std::string>();
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
            }
        }
        else if (key == "flipX") {
            if (val.is_boolean()) {
                out.flipX = val.get<bool>();
            }
        }
        else if (key == "rotation") {
            if (val.is_number()) {
                out.rotation = val.get<double>();
            }
        }
        else if (key == "scaleX") {
            if (val.is_number()) {
                out.scaleX = val.get<double>();
            }
        }
        else if (key == "scaleY") {
            if (val.is_number()) {
                out.scaleY = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dVisualOverride(const NativeGame2dVisualOverride& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (value.frame.has_value()) {
        obj["frame"] = toJson_NativeGame2dEntitySpriteFrame(*value.frame);
    }
    if (value.tint.has_value()) {
        obj["tint"] = nlohmann::json(*value.tint);
    }
    if (value.opacity.has_value()) {
        obj["opacity"] = nlohmann::json(*value.opacity);
    }
    if (value.flipX.has_value()) {
        obj["flipX"] = nlohmann::json(*value.flipX);
    }
    if (value.rotation.has_value()) {
        obj["rotation"] = nlohmann::json(*value.rotation);
    }
    if (value.scaleX.has_value()) {
        obj["scaleX"] = nlohmann::json(*value.scaleX);
    }
    if (value.scaleY.has_value()) {
        obj["scaleY"] = nlohmann::json(*value.scaleY);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dVisualOverride& value) { return toJson_NativeGame2dVisualOverride(value); }

NativeGame2dScriptCommandSetVisual fromJson_NativeGame2dScriptCommandSetVisual(const nlohmann::json& obj) {
    NativeGame2dScriptCommandSetVisual out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScriptCommandSetVisual::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "visual") {
            if (val.is_object()) {
                out.visual = fromJson_NativeGame2dVisualOverride(val);
                out.omittedFields_.reset(NativeGame2dScriptCommandSetVisual::kOmitted_visual);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dScriptCommandSetVisual(const NativeGame2dScriptCommandSetVisual& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dScriptCommandSetVisual::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandSetVisual::kOmitted_visual)) {
        obj["visual"] = toJson_NativeGame2dVisualOverride(value.visual);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dScriptCommandSetVisual& value) { return toJson_NativeGame2dScriptCommandSetVisual(value); }

NativeGame2dScriptCommandSetPosition fromJson_NativeGame2dScriptCommandSetPosition(const nlohmann::json& obj) {
    NativeGame2dScriptCommandSetPosition out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScriptCommandSetPosition::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "position") {
            if (val.is_object()) {
                out.position = fromJson_NativeGame2dVector(val);
                out.omittedFields_.reset(NativeGame2dScriptCommandSetPosition::kOmitted_position);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dScriptCommandSetPosition(const NativeGame2dScriptCommandSetPosition& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dScriptCommandSetPosition::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandSetPosition::kOmitted_position)) {
        obj["position"] = toJson_NativeGame2dVector(value.position);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dScriptCommandSetPosition& value) { return toJson_NativeGame2dScriptCommandSetPosition(value); }

NativeGame2dScriptCommandSetVelocity fromJson_NativeGame2dScriptCommandSetVelocity(const nlohmann::json& obj) {
    NativeGame2dScriptCommandSetVelocity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScriptCommandSetVelocity::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "velocity") {
            if (val.is_object()) {
                out.velocity = fromJson_NativeGame2dVector(val);
                out.omittedFields_.reset(NativeGame2dScriptCommandSetVelocity::kOmitted_velocity);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dScriptCommandSetVelocity(const NativeGame2dScriptCommandSetVelocity& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dScriptCommandSetVelocity::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandSetVelocity::kOmitted_velocity)) {
        obj["velocity"] = toJson_NativeGame2dVector(value.velocity);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dScriptCommandSetVelocity& value) { return toJson_NativeGame2dScriptCommandSetVelocity(value); }

NativeGame2dScriptCommandMove fromJson_NativeGame2dScriptCommandMove(const nlohmann::json& obj) {
    NativeGame2dScriptCommandMove out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScriptCommandMove::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "direction") {
            if (val.is_object()) {
                out.direction = fromJson_NativeGame2dVector(val);
                out.omittedFields_.reset(NativeGame2dScriptCommandMove::kOmitted_direction);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dScriptCommandMove(const NativeGame2dScriptCommandMove& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dScriptCommandMove::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandMove::kOmitted_direction)) {
        obj["direction"] = toJson_NativeGame2dVector(value.direction);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dScriptCommandMove& value) { return toJson_NativeGame2dScriptCommandMove(value); }

NativeGame2dScriptCommandQuery fromJson_NativeGame2dScriptCommandQuery(const nlohmann::json& obj) {
    NativeGame2dScriptCommandQuery out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScriptCommandQuery::kOmitted_kind);
            }
        }
        else if (key == "queryId") {
            if (val.is_string()) {
                out.queryId = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScriptCommandQuery::kOmitted_queryId);
            }
        }
        else if (key == "origin") {
            if (val.is_object()) {
                out.origin = fromJson_NativeGame2dVector(val);
                out.omittedFields_.reset(NativeGame2dScriptCommandQuery::kOmitted_origin);
            }
        }
        else if (key == "direction") {
            if (val.is_object()) {
                out.direction = fromJson_NativeGame2dVector(val);
                out.omittedFields_.reset(NativeGame2dScriptCommandQuery::kOmitted_direction);
            }
        }
        else if (key == "maxDistance") {
            if (val.is_number()) {
                out.maxDistance = val.get<double>();
                out.omittedFields_.reset(NativeGame2dScriptCommandQuery::kOmitted_maxDistance);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dScriptCommandQuery(const NativeGame2dScriptCommandQuery& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dScriptCommandQuery::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandQuery::kOmitted_queryId)) {
        obj["queryId"] = nlohmann::json(value.queryId);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandQuery::kOmitted_origin)) {
        obj["origin"] = toJson_NativeGame2dVector(value.origin);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandQuery::kOmitted_direction)) {
        obj["direction"] = toJson_NativeGame2dVector(value.direction);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandQuery::kOmitted_maxDistance)) {
        obj["maxDistance"] = nlohmann::json(value.maxDistance);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dScriptCommandQuery& value) { return toJson_NativeGame2dScriptCommandQuery(value); }

NativeGame2dScriptCommandAudio fromJson_NativeGame2dScriptCommandAudio(const nlohmann::json& obj) {
    NativeGame2dScriptCommandAudio out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScriptCommandAudio::kOmitted_kind);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScriptCommandAudio::kOmitted_assetId);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "volume") {
            if (val.is_number()) {
                out.volume = val.get<double>();
                out.omittedFields_.reset(NativeGame2dScriptCommandAudio::kOmitted_volume);
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(NativeGame2dScriptCommandAudio::kOmitted_loop);
            }
        }
        else if (key == "bus") {
            if (val.is_string()) {
                out.bus = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScriptCommandAudio::kOmitted_bus);
            }
        }
        else if (key == "music") {
            if (val.is_boolean()) {
                out.music = val.get<bool>();
                out.omittedFields_.reset(NativeGame2dScriptCommandAudio::kOmitted_music);
            }
        }
        else if (key == "position") {
            if (val.is_object()) {
                out.position = fromJson_NativeGame2dVector(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dScriptCommandAudio(const NativeGame2dScriptCommandAudio& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dScriptCommandAudio::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.id.has_value()) {
        obj["id"] = nlohmann::json(*value.id);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandAudio::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandAudio::kOmitted_volume)) {
        obj["volume"] = nlohmann::json(value.volume);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandAudio::kOmitted_loop)) {
        obj["loop"] = nlohmann::json(value.loop);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandAudio::kOmitted_bus)) {
        obj["bus"] = nlohmann::json(value.bus);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandAudio::kOmitted_music)) {
        obj["music"] = nlohmann::json(value.music);
    }
    if (value.position.has_value()) {
        obj["position"] = toJson_NativeGame2dVector(*value.position);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dScriptCommandAudio& value) { return toJson_NativeGame2dScriptCommandAudio(value); }

NativeGame2dScriptCommandParticles fromJson_NativeGame2dScriptCommandParticles(const nlohmann::json& obj) {
    NativeGame2dScriptCommandParticles out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dScriptCommandParticles::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dScriptCommandParticles::kOmitted_count);
            }
        }
        else if (key == "position") {
            if (val.is_object()) {
                out.position = fromJson_NativeGame2dVector(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dScriptCommandParticles(const NativeGame2dScriptCommandParticles& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dScriptCommandParticles::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativeGame2dScriptCommandParticles::kOmitted_count)) {
        obj["count"] = nlohmann::json(value.count);
    }
    if (value.position.has_value()) {
        obj["position"] = toJson_NativeGame2dVector(*value.position);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dScriptCommandParticles& value) { return toJson_NativeGame2dScriptCommandParticles(value); }

NativeGame2dScriptCommand fromJson_NativeGame2dScriptCommand(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "despawn") {
                return fromJson_NativeGameScriptCommandDespawn(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "emit") {
                return fromJson_NativeGameScriptCommandEmit(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "score") {
                return fromJson_NativeGameScriptCommandScore(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "health") {
                return fromJson_NativeGameScriptCommandHealth(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "transition") {
                return fromJson_NativeGameScriptCommandTransition(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "stopAudio") {
                return fromJson_NativeGameScriptCommandStopAudio(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "spawn") {
                return fromJson_NativeGame2dScriptCommandSpawn(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "playAnimation") {
                return fromJson_NativeGame2dScriptCommandPlayAnimation(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setVisual") {
                return fromJson_NativeGame2dScriptCommandSetVisual(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setPosition") {
                return fromJson_NativeGame2dScriptCommandSetPosition(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setVelocity") {
                return fromJson_NativeGame2dScriptCommandSetVelocity(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "move") {
                return fromJson_NativeGame2dScriptCommandMove(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "query") {
                return fromJson_NativeGame2dScriptCommandQuery(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "audio") {
                return fromJson_NativeGame2dScriptCommandAudio(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "particles") {
                return fromJson_NativeGame2dScriptCommandParticles(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "save") {
                return fromJson_NativeSaveCommand(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "load") {
                return fromJson_NativeLoadCommand(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGame2dScriptCommand(const NativeGame2dScriptCommand& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameScriptCommandDespawn>) {
            return toJson_NativeGameScriptCommandDespawn(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandEmit>) {
            return toJson_NativeGameScriptCommandEmit(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandScore>) {
            return toJson_NativeGameScriptCommandScore(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandHealth>) {
            return toJson_NativeGameScriptCommandHealth(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandTransition>) {
            return toJson_NativeGameScriptCommandTransition(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandStopAudio>) {
            return toJson_NativeGameScriptCommandStopAudio(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandSpawn>) {
            return toJson_NativeGame2dScriptCommandSpawn(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandPlayAnimation>) {
            return toJson_NativeGame2dScriptCommandPlayAnimation(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandSetVisual>) {
            return toJson_NativeGame2dScriptCommandSetVisual(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandSetPosition>) {
            return toJson_NativeGame2dScriptCommandSetPosition(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandSetVelocity>) {
            return toJson_NativeGame2dScriptCommandSetVelocity(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandMove>) {
            return toJson_NativeGame2dScriptCommandMove(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandQuery>) {
            return toJson_NativeGame2dScriptCommandQuery(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandAudio>) {
            return toJson_NativeGame2dScriptCommandAudio(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandParticles>) {
            return toJson_NativeGame2dScriptCommandParticles(item);
        }
        else if constexpr (std::is_same_v<T, NativeSaveCommand>) {
            return toJson_NativeSaveCommand(item);
        }
        else if constexpr (std::is_same_v<T, NativeLoadCommand>) {
            return toJson_NativeLoadCommand(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGame2dScriptCommand& val) { return toJson_NativeGame2dScriptCommand(val); }

NativeGameOperationAddScene fromJson_NativeGameOperationAddScene(const nlohmann::json& obj) {
    NativeGameOperationAddScene out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationAddScene::kOmitted_kind);
            }
        }
        else if (key == "scene") {
            if (val.is_object()) {
                out.scene = fromJson_NativeGameScene(val);
                out.omittedFields_.reset(NativeGameOperationAddScene::kOmitted_scene);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationAddScene(const NativeGameOperationAddScene& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationAddScene::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationAddScene::kOmitted_scene)) {
        obj["scene"] = toJson_NativeGameScene(value.scene);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationAddScene& value) { return toJson_NativeGameOperationAddScene(value); }

NativeGameOperationRemoveScene fromJson_NativeGameOperationRemoveScene(const nlohmann::json& obj) {
    NativeGameOperationRemoveScene out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationRemoveScene::kOmitted_kind);
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationRemoveScene::kOmitted_sceneId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationRemoveScene(const NativeGameOperationRemoveScene& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationRemoveScene::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationRemoveScene::kOmitted_sceneId)) {
        obj["sceneId"] = nlohmann::json(value.sceneId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationRemoveScene& value) { return toJson_NativeGameOperationRemoveScene(value); }

NativeGameOperationAddEntity fromJson_NativeGameOperationAddEntity(const nlohmann::json& obj) {
    NativeGameOperationAddEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationAddEntity::kOmitted_kind);
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationAddEntity::kOmitted_sceneId);
            }
        }
        else if (key == "entity") {
            if (val.is_object()) {
                out.entity = fromJson_NativeGameEntity(val);
                out.omittedFields_.reset(NativeGameOperationAddEntity::kOmitted_entity);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationAddEntity(const NativeGameOperationAddEntity& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationAddEntity::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationAddEntity::kOmitted_sceneId)) {
        obj["sceneId"] = nlohmann::json(value.sceneId);
    }
    if (!value.omittedFields_.test(NativeGameOperationAddEntity::kOmitted_entity)) {
        obj["entity"] = toJson_NativeGameEntity(value.entity);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationAddEntity& value) { return toJson_NativeGameOperationAddEntity(value); }

NativeGameOperationUpdateEntity fromJson_NativeGameOperationUpdateEntity(const nlohmann::json& obj) {
    NativeGameOperationUpdateEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationUpdateEntity::kOmitted_kind);
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationUpdateEntity::kOmitted_sceneId);
            }
        }
        else if (key == "entity") {
            if (val.is_object()) {
                out.entity = fromJson_NativeGameEntity(val);
                out.omittedFields_.reset(NativeGameOperationUpdateEntity::kOmitted_entity);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationUpdateEntity(const NativeGameOperationUpdateEntity& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationUpdateEntity::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationUpdateEntity::kOmitted_sceneId)) {
        obj["sceneId"] = nlohmann::json(value.sceneId);
    }
    if (!value.omittedFields_.test(NativeGameOperationUpdateEntity::kOmitted_entity)) {
        obj["entity"] = toJson_NativeGameEntity(value.entity);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationUpdateEntity& value) { return toJson_NativeGameOperationUpdateEntity(value); }

NativeGameOperationRemoveEntity fromJson_NativeGameOperationRemoveEntity(const nlohmann::json& obj) {
    NativeGameOperationRemoveEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationRemoveEntity::kOmitted_kind);
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationRemoveEntity::kOmitted_sceneId);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationRemoveEntity::kOmitted_entityId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationRemoveEntity(const NativeGameOperationRemoveEntity& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationRemoveEntity::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationRemoveEntity::kOmitted_sceneId)) {
        obj["sceneId"] = nlohmann::json(value.sceneId);
    }
    if (!value.omittedFields_.test(NativeGameOperationRemoveEntity::kOmitted_entityId)) {
        obj["entityId"] = nlohmann::json(value.entityId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationRemoveEntity& value) { return toJson_NativeGameOperationRemoveEntity(value); }

NativeGameOperationCloneEntity fromJson_NativeGameOperationCloneEntity(const nlohmann::json& obj) {
    NativeGameOperationCloneEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationCloneEntity::kOmitted_kind);
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationCloneEntity::kOmitted_sceneId);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationCloneEntity::kOmitted_entityId);
            }
        }
        else if (key == "newId") {
            if (val.is_string()) {
                out.newId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationCloneEntity::kOmitted_newId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationCloneEntity(const NativeGameOperationCloneEntity& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationCloneEntity::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationCloneEntity::kOmitted_sceneId)) {
        obj["sceneId"] = nlohmann::json(value.sceneId);
    }
    if (!value.omittedFields_.test(NativeGameOperationCloneEntity::kOmitted_entityId)) {
        obj["entityId"] = nlohmann::json(value.entityId);
    }
    if (!value.omittedFields_.test(NativeGameOperationCloneEntity::kOmitted_newId)) {
        obj["newId"] = nlohmann::json(value.newId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationCloneEntity& value) { return toJson_NativeGameOperationCloneEntity(value); }

NativeGameOperationAddPrefab fromJson_NativeGameOperationAddPrefab(const nlohmann::json& obj) {
    NativeGameOperationAddPrefab out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationAddPrefab::kOmitted_kind);
            }
        }
        else if (key == "prefab") {
            if (val.is_object()) {
                out.prefab = fromJson_NativeGamePrefab(val);
                out.omittedFields_.reset(NativeGameOperationAddPrefab::kOmitted_prefab);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationAddPrefab(const NativeGameOperationAddPrefab& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationAddPrefab::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationAddPrefab::kOmitted_prefab)) {
        obj["prefab"] = toJson_NativeGamePrefab(value.prefab);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationAddPrefab& value) { return toJson_NativeGameOperationAddPrefab(value); }

NativeGameOperationRemovePrefab fromJson_NativeGameOperationRemovePrefab(const nlohmann::json& obj) {
    NativeGameOperationRemovePrefab out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationRemovePrefab::kOmitted_kind);
            }
        }
        else if (key == "prefabId") {
            if (val.is_string()) {
                out.prefabId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationRemovePrefab::kOmitted_prefabId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationRemovePrefab(const NativeGameOperationRemovePrefab& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationRemovePrefab::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationRemovePrefab::kOmitted_prefabId)) {
        obj["prefabId"] = nlohmann::json(value.prefabId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationRemovePrefab& value) { return toJson_NativeGameOperationRemovePrefab(value); }

NativeGameOperationSetScript fromJson_NativeGameOperationSetScript(const nlohmann::json& obj) {
    NativeGameOperationSetScript out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationSetScript::kOmitted_kind);
            }
        }
        else if (key == "script") {
            if (val.is_object()) {
                out.script = fromJson_NativeGameScript(val);
                out.omittedFields_.reset(NativeGameOperationSetScript::kOmitted_script);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationSetScript(const NativeGameOperationSetScript& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationSetScript::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationSetScript::kOmitted_script)) {
        obj["script"] = toJson_NativeGameScript(value.script);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationSetScript& value) { return toJson_NativeGameOperationSetScript(value); }

NativeGameOperationRemoveScript fromJson_NativeGameOperationRemoveScript(const nlohmann::json& obj) {
    NativeGameOperationRemoveScript out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationRemoveScript::kOmitted_kind);
            }
        }
        else if (key == "scriptId") {
            if (val.is_string()) {
                out.scriptId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationRemoveScript::kOmitted_scriptId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationRemoveScript(const NativeGameOperationRemoveScript& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationRemoveScript::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationRemoveScript::kOmitted_scriptId)) {
        obj["scriptId"] = nlohmann::json(value.scriptId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationRemoveScript& value) { return toJson_NativeGameOperationRemoveScript(value); }

NativeGameOperationSetAsset fromJson_NativeGameOperationSetAsset(const nlohmann::json& obj) {
    NativeGameOperationSetAsset out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationSetAsset::kOmitted_kind);
            }
        }
        else if (key == "asset") {
            if (val.is_object()) {
                out.asset = fromJson_NativeGameAsset(val);
                out.omittedFields_.reset(NativeGameOperationSetAsset::kOmitted_asset);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationSetAsset(const NativeGameOperationSetAsset& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationSetAsset::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationSetAsset::kOmitted_asset)) {
        obj["asset"] = toJson_NativeGameAsset(value.asset);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationSetAsset& value) { return toJson_NativeGameOperationSetAsset(value); }

NativeGameOperationRemoveAsset fromJson_NativeGameOperationRemoveAsset(const nlohmann::json& obj) {
    NativeGameOperationRemoveAsset out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationRemoveAsset::kOmitted_kind);
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationRemoveAsset::kOmitted_assetId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationRemoveAsset(const NativeGameOperationRemoveAsset& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationRemoveAsset::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationRemoveAsset::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationRemoveAsset& value) { return toJson_NativeGameOperationRemoveAsset(value); }

NativeGameOperationSetInputActions fromJson_NativeGameOperationSetInputActions(const nlohmann::json& obj) {
    NativeGameOperationSetInputActions out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationSetInputActions::kOmitted_kind);
            }
        }
        else if (key == "inputActions") {
            if (val.is_array()) {
                out.inputActions = [&]() { std::vector<NativeGameInputAction> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameInputAction(el)); } return v; }();
                out.omittedFields_.reset(NativeGameOperationSetInputActions::kOmitted_inputActions);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationSetInputActions(const NativeGameOperationSetInputActions& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationSetInputActions::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationSetInputActions::kOmitted_inputActions)) {
        obj["inputActions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.inputActions)) { a.push_back(toJson_NativeGameInputAction(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationSetInputActions& value) { return toJson_NativeGameOperationSetInputActions(value); }

NativeGameOperationSetTitle fromJson_NativeGameOperationSetTitle(const nlohmann::json& obj) {
    NativeGameOperationSetTitle out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationSetTitle::kOmitted_kind);
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationSetTitle::kOmitted_title);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationSetTitle(const NativeGameOperationSetTitle& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationSetTitle::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationSetTitle::kOmitted_title)) {
        obj["title"] = nlohmann::json(value.title);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationSetTitle& value) { return toJson_NativeGameOperationSetTitle(value); }

NativeGameOperationReplaceDocument fromJson_NativeGameOperationReplaceDocument(const nlohmann::json& obj) {
    NativeGameOperationReplaceDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameOperationReplaceDocument::kOmitted_kind);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_NativeGame3dDocument(val);
                out.omittedFields_.reset(NativeGameOperationReplaceDocument::kOmitted_document);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameOperationReplaceDocument(const NativeGameOperationReplaceDocument& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameOperationReplaceDocument::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameOperationReplaceDocument::kOmitted_document)) {
        obj["document"] = toJson_NativeGame3dDocument(value.document);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameOperationReplaceDocument& value) { return toJson_NativeGameOperationReplaceDocument(value); }

NativeGameOperation fromJson_NativeGameOperation(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "addScene") {
                return fromJson_NativeGameOperationAddScene(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeScene") {
                return fromJson_NativeGameOperationRemoveScene(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "addEntity") {
                return fromJson_NativeGameOperationAddEntity(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "updateEntity") {
                return fromJson_NativeGameOperationUpdateEntity(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeEntity") {
                return fromJson_NativeGameOperationRemoveEntity(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "cloneEntity") {
                return fromJson_NativeGameOperationCloneEntity(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "addPrefab") {
                return fromJson_NativeGameOperationAddPrefab(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removePrefab") {
                return fromJson_NativeGameOperationRemovePrefab(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setScript") {
                return fromJson_NativeGameOperationSetScript(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeScript") {
                return fromJson_NativeGameOperationRemoveScript(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setAsset") {
                return fromJson_NativeGameOperationSetAsset(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeAsset") {
                return fromJson_NativeGameOperationRemoveAsset(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setInputActions") {
                return fromJson_NativeGameOperationSetInputActions(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setTitle") {
                return fromJson_NativeGameOperationSetTitle(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "replaceDocument") {
                return fromJson_NativeGameOperationReplaceDocument(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameOperation(const NativeGameOperation& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameOperationAddScene>) {
            return toJson_NativeGameOperationAddScene(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveScene>) {
            return toJson_NativeGameOperationRemoveScene(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationAddEntity>) {
            return toJson_NativeGameOperationAddEntity(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationUpdateEntity>) {
            return toJson_NativeGameOperationUpdateEntity(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveEntity>) {
            return toJson_NativeGameOperationRemoveEntity(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationCloneEntity>) {
            return toJson_NativeGameOperationCloneEntity(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationAddPrefab>) {
            return toJson_NativeGameOperationAddPrefab(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemovePrefab>) {
            return toJson_NativeGameOperationRemovePrefab(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetScript>) {
            return toJson_NativeGameOperationSetScript(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveScript>) {
            return toJson_NativeGameOperationRemoveScript(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetAsset>) {
            return toJson_NativeGameOperationSetAsset(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveAsset>) {
            return toJson_NativeGameOperationRemoveAsset(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetInputActions>) {
            return toJson_NativeGameOperationSetInputActions(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetTitle>) {
            return toJson_NativeGameOperationSetTitle(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationReplaceDocument>) {
            return toJson_NativeGameOperationReplaceDocument(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameOperation& val) { return toJson_NativeGameOperation(val); }

NativeGameTransaction fromJson_NativeGameTransaction(const nlohmann::json& obj) {
    NativeGameTransaction out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "requestId") {
            if (val.is_string()) {
                out.requestId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameTransaction::kOmitted_requestId);
            }
        }
        else if (key == "expectedRevision") {
            if (val.is_number()) {
                out.expectedRevision = detail::toInt64(val);
                out.omittedFields_.reset(NativeGameTransaction::kOmitted_expectedRevision);
            }
        }
        else if (key == "operations") {
            if (val.is_array()) {
                out.operations = [&]() { std::vector<NativeGameOperation> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameOperation(el)); } return v; }();
                out.omittedFields_.reset(NativeGameTransaction::kOmitted_operations);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameTransaction(const NativeGameTransaction& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameTransaction::kOmitted_requestId)) {
        obj["requestId"] = nlohmann::json(value.requestId);
    }
    if (!value.omittedFields_.test(NativeGameTransaction::kOmitted_expectedRevision)) {
        obj["expectedRevision"] = nlohmann::json(value.expectedRevision);
    }
    if (!value.omittedFields_.test(NativeGameTransaction::kOmitted_operations)) {
        obj["operations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.operations)) { a.push_back(toJson_NativeGameOperation(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGameTransaction& value) { return toJson_NativeGameTransaction(value); }

NativeGame2dOperationSetAsset fromJson_NativeGame2dOperationSetAsset(const nlohmann::json& obj) {
    NativeGame2dOperationSetAsset out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dOperationSetAsset::kOmitted_kind);
            }
        }
        else if (key == "asset") {
            if (val.is_object()) {
                out.asset = fromJson_NativeGame2dAsset(val);
                out.omittedFields_.reset(NativeGame2dOperationSetAsset::kOmitted_asset);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dOperationSetAsset(const NativeGame2dOperationSetAsset& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dOperationSetAsset::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGame2dOperationSetAsset::kOmitted_asset)) {
        obj["asset"] = toJson_NativeGame2dAsset(value.asset);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dOperationSetAsset& value) { return toJson_NativeGame2dOperationSetAsset(value); }

NativeGame2dOperationAddScene fromJson_NativeGame2dOperationAddScene(const nlohmann::json& obj) {
    NativeGame2dOperationAddScene out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dOperationAddScene::kOmitted_kind);
            }
        }
        else if (key == "scene") {
            if (val.is_object()) {
                out.scene = fromJson_NativeGame2dScene(val);
                out.omittedFields_.reset(NativeGame2dOperationAddScene::kOmitted_scene);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dOperationAddScene(const NativeGame2dOperationAddScene& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dOperationAddScene::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGame2dOperationAddScene::kOmitted_scene)) {
        obj["scene"] = toJson_NativeGame2dScene(value.scene);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dOperationAddScene& value) { return toJson_NativeGame2dOperationAddScene(value); }

NativeGame2dOperationAddEntity fromJson_NativeGame2dOperationAddEntity(const nlohmann::json& obj) {
    NativeGame2dOperationAddEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dOperationAddEntity::kOmitted_kind);
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dOperationAddEntity::kOmitted_sceneId);
            }
        }
        else if (key == "entity") {
            if (val.is_object()) {
                out.entity = fromJson_NativeGame2dEntity(val);
                out.omittedFields_.reset(NativeGame2dOperationAddEntity::kOmitted_entity);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dOperationAddEntity(const NativeGame2dOperationAddEntity& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dOperationAddEntity::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGame2dOperationAddEntity::kOmitted_sceneId)) {
        obj["sceneId"] = nlohmann::json(value.sceneId);
    }
    if (!value.omittedFields_.test(NativeGame2dOperationAddEntity::kOmitted_entity)) {
        obj["entity"] = toJson_NativeGame2dEntity(value.entity);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dOperationAddEntity& value) { return toJson_NativeGame2dOperationAddEntity(value); }

NativeGame2dOperationUpdateEntity fromJson_NativeGame2dOperationUpdateEntity(const nlohmann::json& obj) {
    NativeGame2dOperationUpdateEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dOperationUpdateEntity::kOmitted_kind);
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dOperationUpdateEntity::kOmitted_sceneId);
            }
        }
        else if (key == "entity") {
            if (val.is_object()) {
                out.entity = fromJson_NativeGame2dEntity(val);
                out.omittedFields_.reset(NativeGame2dOperationUpdateEntity::kOmitted_entity);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dOperationUpdateEntity(const NativeGame2dOperationUpdateEntity& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dOperationUpdateEntity::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGame2dOperationUpdateEntity::kOmitted_sceneId)) {
        obj["sceneId"] = nlohmann::json(value.sceneId);
    }
    if (!value.omittedFields_.test(NativeGame2dOperationUpdateEntity::kOmitted_entity)) {
        obj["entity"] = toJson_NativeGame2dEntity(value.entity);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dOperationUpdateEntity& value) { return toJson_NativeGame2dOperationUpdateEntity(value); }

NativeGame2dOperationAddPrefab fromJson_NativeGame2dOperationAddPrefab(const nlohmann::json& obj) {
    NativeGame2dOperationAddPrefab out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dOperationAddPrefab::kOmitted_kind);
            }
        }
        else if (key == "prefab") {
            if (val.is_object()) {
                out.prefab = fromJson_NativeGame2dPrefab(val);
                out.omittedFields_.reset(NativeGame2dOperationAddPrefab::kOmitted_prefab);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dOperationAddPrefab(const NativeGame2dOperationAddPrefab& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dOperationAddPrefab::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGame2dOperationAddPrefab::kOmitted_prefab)) {
        obj["prefab"] = toJson_NativeGame2dPrefab(value.prefab);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dOperationAddPrefab& value) { return toJson_NativeGame2dOperationAddPrefab(value); }

NativeGame2dOperationReplaceDocument fromJson_NativeGame2dOperationReplaceDocument(const nlohmann::json& obj) {
    NativeGame2dOperationReplaceDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dOperationReplaceDocument::kOmitted_kind);
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = fromJson_NativeGame2dDocument(val);
                out.omittedFields_.reset(NativeGame2dOperationReplaceDocument::kOmitted_document);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dOperationReplaceDocument(const NativeGame2dOperationReplaceDocument& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dOperationReplaceDocument::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGame2dOperationReplaceDocument::kOmitted_document)) {
        obj["document"] = toJson_NativeGame2dDocument(value.document);
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dOperationReplaceDocument& value) { return toJson_NativeGame2dOperationReplaceDocument(value); }

NativeGame2dOperation fromJson_NativeGame2dOperation(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setAsset") {
                return fromJson_NativeGame2dOperationSetAsset(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeScene") {
                return fromJson_NativeGameOperationRemoveScene(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeEntity") {
                return fromJson_NativeGameOperationRemoveEntity(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "cloneEntity") {
                return fromJson_NativeGameOperationCloneEntity(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removePrefab") {
                return fromJson_NativeGameOperationRemovePrefab(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setScript") {
                return fromJson_NativeGameOperationSetScript(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeScript") {
                return fromJson_NativeGameOperationRemoveScript(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeAsset") {
                return fromJson_NativeGameOperationRemoveAsset(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setInputActions") {
                return fromJson_NativeGameOperationSetInputActions(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setTitle") {
                return fromJson_NativeGameOperationSetTitle(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "addScene") {
                return fromJson_NativeGame2dOperationAddScene(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "addEntity") {
                return fromJson_NativeGame2dOperationAddEntity(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "updateEntity") {
                return fromJson_NativeGame2dOperationUpdateEntity(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "addPrefab") {
                return fromJson_NativeGame2dOperationAddPrefab(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "replaceDocument") {
                return fromJson_NativeGame2dOperationReplaceDocument(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGame2dOperation(const NativeGame2dOperation& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGame2dOperationSetAsset>) {
            return toJson_NativeGame2dOperationSetAsset(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveScene>) {
            return toJson_NativeGameOperationRemoveScene(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveEntity>) {
            return toJson_NativeGameOperationRemoveEntity(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationCloneEntity>) {
            return toJson_NativeGameOperationCloneEntity(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemovePrefab>) {
            return toJson_NativeGameOperationRemovePrefab(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetScript>) {
            return toJson_NativeGameOperationSetScript(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveScript>) {
            return toJson_NativeGameOperationRemoveScript(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveAsset>) {
            return toJson_NativeGameOperationRemoveAsset(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetInputActions>) {
            return toJson_NativeGameOperationSetInputActions(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetTitle>) {
            return toJson_NativeGameOperationSetTitle(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dOperationAddScene>) {
            return toJson_NativeGame2dOperationAddScene(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dOperationAddEntity>) {
            return toJson_NativeGame2dOperationAddEntity(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dOperationUpdateEntity>) {
            return toJson_NativeGame2dOperationUpdateEntity(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dOperationAddPrefab>) {
            return toJson_NativeGame2dOperationAddPrefab(item);
        }
        else if constexpr (std::is_same_v<T, NativeGame2dOperationReplaceDocument>) {
            return toJson_NativeGame2dOperationReplaceDocument(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGame2dOperation& val) { return toJson_NativeGame2dOperation(val); }

NativeGame2dTransaction fromJson_NativeGame2dTransaction(const nlohmann::json& obj) {
    NativeGame2dTransaction out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "requestId") {
            if (val.is_string()) {
                out.requestId = val.get<std::string>();
                out.omittedFields_.reset(NativeGame2dTransaction::kOmitted_requestId);
            }
        }
        else if (key == "expectedRevision") {
            if (val.is_number()) {
                out.expectedRevision = detail::toInt64(val);
                out.omittedFields_.reset(NativeGame2dTransaction::kOmitted_expectedRevision);
            }
        }
        else if (key == "operations") {
            if (val.is_array()) {
                out.operations = [&]() { std::vector<NativeGame2dOperation> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dOperation(el)); } return v; }();
                out.omittedFields_.reset(NativeGame2dTransaction::kOmitted_operations);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame2dTransaction(const NativeGame2dTransaction& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame2dTransaction::kOmitted_requestId)) {
        obj["requestId"] = nlohmann::json(value.requestId);
    }
    if (!value.omittedFields_.test(NativeGame2dTransaction::kOmitted_expectedRevision)) {
        obj["expectedRevision"] = nlohmann::json(value.expectedRevision);
    }
    if (!value.omittedFields_.test(NativeGame2dTransaction::kOmitted_operations)) {
        obj["operations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.operations)) { a.push_back(toJson_NativeGame2dOperation(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGame2dTransaction& value) { return toJson_NativeGame2dTransaction(value); }

NativeGameEventOption0 fromJson_NativeGameEventOption0(const nlohmann::json& obj) {
    NativeGameEventOption0 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "a") {
            if (val.is_string()) {
                out.a = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEventOption0::kOmitted_a);
            }
        }
        else if (key == "b") {
            if (val.is_string()) {
                out.b = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEventOption0::kOmitted_b);
            }
        }
        else if (key == "sensor") {
            if (val.is_boolean()) {
                out.sensor = val.get<bool>();
                out.omittedFields_.reset(NativeGameEventOption0::kOmitted_sensor);
            }
        }
        else if (key == "phase") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameEventOption0Phase(val.get_ref<const std::string&>())) {
                    out.phase = *parsed;
                    out.omittedFields_.reset(NativeGameEventOption0::kOmitted_phase);
                }
            }
        }
        else if (key == "normalX") {
            if (val.is_number()) {
                out.normalX = val.get<double>();
            }
        }
        else if (key == "normalY") {
            if (val.is_number()) {
                out.normalY = val.get<double>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEventOption0(const NativeGameEventOption0& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEventOption0::kOmitted_a)) {
        obj["a"] = nlohmann::json(value.a);
    }
    if (!value.omittedFields_.test(NativeGameEventOption0::kOmitted_b)) {
        obj["b"] = nlohmann::json(value.b);
    }
    if (!value.omittedFields_.test(NativeGameEventOption0::kOmitted_sensor)) {
        obj["sensor"] = nlohmann::json(value.sensor);
    }
    if (!value.omittedFields_.test(NativeGameEventOption0::kOmitted_phase)) {
        obj["phase"] = nlohmann::json(std::string(toJsonString(value.phase)));
    }
    if (value.normalX.has_value()) {
        obj["normalX"] = nlohmann::json(*value.normalX);
    }
    if (value.normalY.has_value()) {
        obj["normalY"] = nlohmann::json(*value.normalY);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEventOption0& value) { return toJson_NativeGameEventOption0(value); }

NativeGameEventOption1 fromJson_NativeGameEventOption1(const nlohmann::json& obj) {
    NativeGameEventOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEventOption1::kOmitted_kind);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEventOption1::kOmitted_name);
            }
        }
        else if (key == "data") {
            out.data = fromJson_OpaqueJson(val);
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEventOption1(const NativeGameEventOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEventOption1::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameEventOption1::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (value.data.has_value()) {
        obj["data"] = toJson(*value.data);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEventOption1& value) { return toJson_NativeGameEventOption1(value); }

NativeGameEventOption2 fromJson_NativeGameEventOption2(const nlohmann::json& obj) {
    NativeGameEventOption2 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEventOption2::kOmitted_kind);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEventOption2::kOmitted_entityId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEventOption2(const NativeGameEventOption2& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEventOption2::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameEventOption2::kOmitted_entityId)) {
        obj["entityId"] = nlohmann::json(value.entityId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEventOption2& value) { return toJson_NativeGameEventOption2(value); }

NativeGameEventOption3 fromJson_NativeGameEventOption3(const nlohmann::json& obj) {
    NativeGameEventOption3 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEventOption3::kOmitted_kind);
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameEventOption3::kOmitted_sceneId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameEventOption3(const NativeGameEventOption3& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameEventOption3::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeGameEventOption3::kOmitted_sceneId)) {
        obj["sceneId"] = nlohmann::json(value.sceneId);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameEventOption3& value) { return toJson_NativeGameEventOption3(value); }

NativeGameEvent fromJson_NativeGameEvent(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "emit")) {
            return fromJson_NativeGameEventOption1(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "collected")) {
            return fromJson_NativeGameEventOption2(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "sceneEnter")) {
            return fromJson_NativeGameEventOption3(val);
        }
    }
    if (val.is_object()) { return fromJson_NativeGameEventOption0(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeGameEvent(const NativeGameEvent& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameEventOption0>) {
            return toJson_NativeGameEventOption0(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameEventOption1>) {
            return toJson_NativeGameEventOption1(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameEventOption2>) {
            return toJson_NativeGameEventOption2(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameEventOption3>) {
            return toJson_NativeGameEventOption3(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeGameEvent& val) { return toJson_NativeGameEvent(val); }

NativePresentationEventOption0 fromJson_NativePresentationEventOption0(const nlohmann::json& obj) {
    NativePresentationEventOption0 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(NativePresentationEventOption0::kOmitted_generation);
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(NativePresentationEventOption0::kOmitted_tick);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption0::kOmitted_id);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "presentationType") {
            if (val.is_string()) {
                out.presentationType = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption0::kOmitted_presentationType);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption0::kOmitted_kind);
            }
        }
        else if (key == "emitter") {
            if (val.is_string()) {
                out.emitter = val.get<std::string>();
            }
        }
        else if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativePresentationEventOption0(const NativePresentationEventOption0& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativePresentationEventOption0::kOmitted_generation)) {
        obj["generation"] = nlohmann::json(value.generation);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption0::kOmitted_tick)) {
        obj["tick"] = nlohmann::json(value.tick);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption0::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption0::kOmitted_presentationType)) {
        obj["presentationType"] = nlohmann::json(value.presentationType);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption0::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (value.emitter.has_value()) {
        obj["emitter"] = nlohmann::json(*value.emitter);
    }
    if (value.count.has_value()) {
        obj["count"] = nlohmann::json(*value.count);
    }
    return obj;
}

nlohmann::json toJson(const NativePresentationEventOption0& value) { return toJson_NativePresentationEventOption0(value); }

NativePresentationEventOption1Position fromJson_NativePresentationEventOption1Position(const nlohmann::json& val) {
    if ((val.is_array() && val.size() == 3)) { return std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()}; }
    if (val.is_object()) { return fromJson_NativeGame2dVector(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativePresentationEventOption1Position(const NativePresentationEventOption1Position& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, std::array<double, 3>>) {
            return [&]() { const auto& tup = (item); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dVector>) {
            return toJson_NativeGame2dVector(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativePresentationEventOption1Position& val) { return toJson_NativePresentationEventOption1Position(val); }

NativePresentationEventOption1 fromJson_NativePresentationEventOption1(const nlohmann::json& obj) {
    NativePresentationEventOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(NativePresentationEventOption1::kOmitted_generation);
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(NativePresentationEventOption1::kOmitted_tick);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption1::kOmitted_id);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "presentationType") {
            if (val.is_string()) {
                out.presentationType = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption1::kOmitted_presentationType);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption1::kOmitted_kind);
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption1::kOmitted_assetId);
            }
        }
        else if (key == "volume") {
            if (val.is_number()) {
                out.volume = val.get<double>();
                out.omittedFields_.reset(NativePresentationEventOption1::kOmitted_volume);
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(NativePresentationEventOption1::kOmitted_loop);
            }
        }
        else if (key == "bus") {
            if (val.is_string()) {
                out.bus = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption1::kOmitted_bus);
            }
        }
        else if (key == "music") {
            if (val.is_boolean()) {
                out.music = val.get<bool>();
                out.omittedFields_.reset(NativePresentationEventOption1::kOmitted_music);
            }
        }
        else if (key == "position") {
            out.position = fromJson_NativePresentationEventOption1Position(val);
        }
        else if (key == "startTick") {
            if (val.is_number()) {
                out.startTick = detail::toInt64(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativePresentationEventOption1(const NativePresentationEventOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativePresentationEventOption1::kOmitted_generation)) {
        obj["generation"] = nlohmann::json(value.generation);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption1::kOmitted_tick)) {
        obj["tick"] = nlohmann::json(value.tick);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption1::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption1::kOmitted_presentationType)) {
        obj["presentationType"] = nlohmann::json(value.presentationType);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption1::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption1::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption1::kOmitted_volume)) {
        obj["volume"] = nlohmann::json(value.volume);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption1::kOmitted_loop)) {
        obj["loop"] = nlohmann::json(value.loop);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption1::kOmitted_bus)) {
        obj["bus"] = nlohmann::json(value.bus);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption1::kOmitted_music)) {
        obj["music"] = nlohmann::json(value.music);
    }
    if (value.position.has_value()) {
        obj["position"] = toJson_NativePresentationEventOption1Position(*value.position);
    }
    if (value.startTick.has_value()) {
        obj["startTick"] = nlohmann::json(*value.startTick);
    }
    return obj;
}

nlohmann::json toJson(const NativePresentationEventOption1& value) { return toJson_NativePresentationEventOption1(value); }

NativePresentationEventOption2 fromJson_NativePresentationEventOption2(const nlohmann::json& obj) {
    NativePresentationEventOption2 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(NativePresentationEventOption2::kOmitted_generation);
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(NativePresentationEventOption2::kOmitted_tick);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption2::kOmitted_id);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "presentationType") {
            if (val.is_string()) {
                out.presentationType = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption2::kOmitted_presentationType);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption2::kOmitted_kind);
            }
        }
        else if (key == "voiceId") {
            if (val.is_string()) {
                out.voiceId = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption2::kOmitted_voiceId);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativePresentationEventOption2(const NativePresentationEventOption2& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativePresentationEventOption2::kOmitted_generation)) {
        obj["generation"] = nlohmann::json(value.generation);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption2::kOmitted_tick)) {
        obj["tick"] = nlohmann::json(value.tick);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption2::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption2::kOmitted_presentationType)) {
        obj["presentationType"] = nlohmann::json(value.presentationType);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption2::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption2::kOmitted_voiceId)) {
        obj["voiceId"] = nlohmann::json(value.voiceId);
    }
    return obj;
}

nlohmann::json toJson(const NativePresentationEventOption2& value) { return toJson_NativePresentationEventOption2(value); }

NativePresentationEventOption3 fromJson_NativePresentationEventOption3(const nlohmann::json& obj) {
    NativePresentationEventOption3 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(NativePresentationEventOption3::kOmitted_generation);
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(NativePresentationEventOption3::kOmitted_tick);
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption3::kOmitted_id);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "presentationType") {
            if (val.is_string()) {
                out.presentationType = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption3::kOmitted_presentationType);
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativePresentationEventOption3::kOmitted_kind);
            }
        }
        else if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
                out.omittedFields_.reset(NativePresentationEventOption3::kOmitted_count);
            }
        }
        else if (key == "position") {
            out.position = fromJson_NativePresentationEventOption1Position(val);
        }
    }
    return out;
}

nlohmann::json toJson_NativePresentationEventOption3(const NativePresentationEventOption3& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativePresentationEventOption3::kOmitted_generation)) {
        obj["generation"] = nlohmann::json(value.generation);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption3::kOmitted_tick)) {
        obj["tick"] = nlohmann::json(value.tick);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption3::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption3::kOmitted_presentationType)) {
        obj["presentationType"] = nlohmann::json(value.presentationType);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption3::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativePresentationEventOption3::kOmitted_count)) {
        obj["count"] = nlohmann::json(value.count);
    }
    if (value.position.has_value()) {
        obj["position"] = toJson_NativePresentationEventOption1Position(*value.position);
    }
    return obj;
}

nlohmann::json toJson(const NativePresentationEventOption3& value) { return toJson_NativePresentationEventOption3(value); }

NativePresentationEvent fromJson_NativePresentationEvent(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("presentationType") && val.at("presentationType").is_string() && val.at("presentationType").get_ref<const std::string&>() == "emitter") && (val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "particles")) {
            return fromJson_NativePresentationEventOption0(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("presentationType") && val.at("presentationType").is_string() && val.at("presentationType").get_ref<const std::string&>() == "audio") && (val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "play")) {
            return fromJson_NativePresentationEventOption1(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("presentationType") && val.at("presentationType").is_string() && val.at("presentationType").get_ref<const std::string&>() == "audio") && (val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "stop")) {
            return fromJson_NativePresentationEventOption2(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("presentationType") && val.at("presentationType").is_string() && val.at("presentationType").get_ref<const std::string&>() == "particles") && (val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "emit")) {
            return fromJson_NativePresentationEventOption3(val);
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativePresentationEvent(const NativePresentationEvent& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativePresentationEventOption0>) {
            return toJson_NativePresentationEventOption0(item);
        }
        else if constexpr (std::is_same_v<T, NativePresentationEventOption1>) {
            return toJson_NativePresentationEventOption1(item);
        }
        else if constexpr (std::is_same_v<T, NativePresentationEventOption2>) {
            return toJson_NativePresentationEventOption2(item);
        }
        else if constexpr (std::is_same_v<T, NativePresentationEventOption3>) {
            return toJson_NativePresentationEventOption3(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativePresentationEvent& val) { return toJson_NativePresentationEvent(val); }

NativeSaveRequestSave fromJson_NativeSaveRequestSave(const nlohmann::json& obj) {
    NativeSaveRequestSave out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeSaveRequestSave::kOmitted_kind);
            }
        }
        else if (key == "scope") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeSaveScope(val.get_ref<const std::string&>())) {
                    out.scope = *parsed;
                    out.omittedFields_.reset(NativeSaveRequestSave::kOmitted_scope);
                }
            }
        }
        else if (key == "slot") {
            if (val.is_string()) {
                out.slot = val.get<std::string>();
                out.omittedFields_.reset(NativeSaveRequestSave::kOmitted_slot);
            }
        }
        else if (key == "data") {
            if (val.is_object()) {
                out.data = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
                out.omittedFields_.reset(NativeSaveRequestSave::kOmitted_data);
            }
        }
        else if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(NativeSaveRequestSave::kOmitted_generation);
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(NativeSaveRequestSave::kOmitted_tick);
            }
        }
        else if (key == "sequence") {
            if (val.is_number()) {
                out.sequence = detail::toInt64(val);
                out.omittedFields_.reset(NativeSaveRequestSave::kOmitted_sequence);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeSaveRequestSave(const NativeSaveRequestSave& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeSaveRequestSave::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeSaveRequestSave::kOmitted_scope)) {
        obj["scope"] = nlohmann::json(std::string(toJsonString(value.scope)));
    }
    if (!value.omittedFields_.test(NativeSaveRequestSave::kOmitted_slot)) {
        obj["slot"] = nlohmann::json(value.slot);
    }
    if (!value.omittedFields_.test(NativeSaveRequestSave::kOmitted_data)) {
        obj["data"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.data)) { o[mk] = toJson(mv); } return o; }();
    }
    if (!value.omittedFields_.test(NativeSaveRequestSave::kOmitted_generation)) {
        obj["generation"] = nlohmann::json(value.generation);
    }
    if (!value.omittedFields_.test(NativeSaveRequestSave::kOmitted_tick)) {
        obj["tick"] = nlohmann::json(value.tick);
    }
    if (!value.omittedFields_.test(NativeSaveRequestSave::kOmitted_sequence)) {
        obj["sequence"] = nlohmann::json(value.sequence);
    }
    return obj;
}

nlohmann::json toJson(const NativeSaveRequestSave& value) { return toJson_NativeSaveRequestSave(value); }

NativeSaveRequestLoad fromJson_NativeSaveRequestLoad(const nlohmann::json& obj) {
    NativeSaveRequestLoad out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeSaveRequestLoad::kOmitted_kind);
            }
        }
        else if (key == "scope") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeSaveScope(val.get_ref<const std::string&>())) {
                    out.scope = *parsed;
                    out.omittedFields_.reset(NativeSaveRequestLoad::kOmitted_scope);
                }
            }
        }
        else if (key == "slot") {
            if (val.is_string()) {
                out.slot = val.get<std::string>();
                out.omittedFields_.reset(NativeSaveRequestLoad::kOmitted_slot);
            }
        }
        else if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(NativeSaveRequestLoad::kOmitted_generation);
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(NativeSaveRequestLoad::kOmitted_tick);
            }
        }
        else if (key == "sequence") {
            if (val.is_number()) {
                out.sequence = detail::toInt64(val);
                out.omittedFields_.reset(NativeSaveRequestLoad::kOmitted_sequence);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeSaveRequestLoad(const NativeSaveRequestLoad& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeSaveRequestLoad::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeSaveRequestLoad::kOmitted_scope)) {
        obj["scope"] = nlohmann::json(std::string(toJsonString(value.scope)));
    }
    if (!value.omittedFields_.test(NativeSaveRequestLoad::kOmitted_slot)) {
        obj["slot"] = nlohmann::json(value.slot);
    }
    if (!value.omittedFields_.test(NativeSaveRequestLoad::kOmitted_generation)) {
        obj["generation"] = nlohmann::json(value.generation);
    }
    if (!value.omittedFields_.test(NativeSaveRequestLoad::kOmitted_tick)) {
        obj["tick"] = nlohmann::json(value.tick);
    }
    if (!value.omittedFields_.test(NativeSaveRequestLoad::kOmitted_sequence)) {
        obj["sequence"] = nlohmann::json(value.sequence);
    }
    return obj;
}

nlohmann::json toJson(const NativeSaveRequestLoad& value) { return toJson_NativeSaveRequestLoad(value); }

NativeSaveRequest fromJson_NativeSaveRequest(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "save") {
                return fromJson_NativeSaveRequestSave(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "load") {
                return fromJson_NativeSaveRequestLoad(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeSaveRequest(const NativeSaveRequest& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeSaveRequestSave>) {
            return toJson_NativeSaveRequestSave(item);
        }
        else if constexpr (std::is_same_v<T, NativeSaveRequestLoad>) {
            return toJson_NativeSaveRequestLoad(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeSaveRequest& val) { return toJson_NativeSaveRequest(val); }

NativeFrame2DQueryResultsItem fromJson_NativeFrame2DQueryResultsItem(const nlohmann::json& obj) {
    NativeFrame2DQueryResultsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "queryId") {
            if (val.is_string()) {
                out.queryId = val.get<std::string>();
                out.omittedFields_.reset(NativeFrame2DQueryResultsItem::kOmitted_queryId);
            }
        }
        else if (key == "ownerId") {
            if (val.is_string()) {
                out.ownerId = val.get<std::string>();
                out.omittedFields_.reset(NativeFrame2DQueryResultsItem::kOmitted_ownerId);
            }
        }
        else if (key == "hit") {
            if (val.is_boolean()) {
                out.hit = val.get<bool>();
                out.omittedFields_.reset(NativeFrame2DQueryResultsItem::kOmitted_hit);
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            }
        }
        else if (key == "fraction") {
            if (val.is_number()) {
                out.fraction = val.get<double>();
            }
        }
        else if (key == "position") {
            out.position = fromJson_NativePresentationEventOption1Position(val);
        }
        else if (key == "normal") {
            if ((val.is_array() && val.size() == 3)) {
                out.normal = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeFrame2DQueryResultsItem(const NativeFrame2DQueryResultsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeFrame2DQueryResultsItem::kOmitted_queryId)) {
        obj["queryId"] = nlohmann::json(value.queryId);
    }
    if (!value.omittedFields_.test(NativeFrame2DQueryResultsItem::kOmitted_ownerId)) {
        obj["ownerId"] = nlohmann::json(value.ownerId);
    }
    if (!value.omittedFields_.test(NativeFrame2DQueryResultsItem::kOmitted_hit)) {
        obj["hit"] = nlohmann::json(value.hit);
    }
    if (value.entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*value.entityId);
    }
    if (value.fraction.has_value()) {
        obj["fraction"] = nlohmann::json(*value.fraction);
    }
    if (value.position.has_value()) {
        obj["position"] = toJson_NativePresentationEventOption1Position(*value.position);
    }
    if (value.normal.has_value()) {
        obj["normal"] = [&]() { const auto& tup = (*value.normal); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeFrame2DQueryResultsItem& value) { return toJson_NativeFrame2DQueryResultsItem(value); }

NativeFrame2DLogsItem fromJson_NativeFrame2DLogsItem(const nlohmann::json& obj) {
    NativeFrame2DLogsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(NativeFrame2DLogsItem::kOmitted_entityId);
            }
        }
        else if (key == "behaviorId") {
            if (val.is_string()) {
                out.behaviorId = val.get<std::string>();
                out.omittedFields_.reset(NativeFrame2DLogsItem::kOmitted_behaviorId);
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(NativeFrame2DLogsItem::kOmitted_tick);
            }
        }
        else if (key == "message") {
            if (val.is_string()) {
                out.message = val.get<std::string>();
                out.omittedFields_.reset(NativeFrame2DLogsItem::kOmitted_message);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeFrame2DLogsItem(const NativeFrame2DLogsItem& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeFrame2DLogsItem::kOmitted_entityId)) {
        obj["entityId"] = nlohmann::json(value.entityId);
    }
    if (!value.omittedFields_.test(NativeFrame2DLogsItem::kOmitted_behaviorId)) {
        obj["behaviorId"] = nlohmann::json(value.behaviorId);
    }
    if (!value.omittedFields_.test(NativeFrame2DLogsItem::kOmitted_tick)) {
        obj["tick"] = nlohmann::json(value.tick);
    }
    if (!value.omittedFields_.test(NativeFrame2DLogsItem::kOmitted_message)) {
        obj["message"] = nlohmann::json(value.message);
    }
    return obj;
}

nlohmann::json toJson(const NativeFrame2DLogsItem& value) { return toJson_NativeFrame2DLogsItem(value); }

NativeFrameEntity2DTouching fromJson_NativeFrameEntity2DTouching(const nlohmann::json& obj) {
    NativeFrameEntity2DTouching out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "up") {
            if (val.is_boolean()) {
                out.up = val.get<bool>();
                out.omittedFields_.reset(NativeFrameEntity2DTouching::kOmitted_up);
            }
        }
        else if (key == "down") {
            if (val.is_boolean()) {
                out.down = val.get<bool>();
                out.omittedFields_.reset(NativeFrameEntity2DTouching::kOmitted_down);
            }
        }
        else if (key == "left") {
            if (val.is_boolean()) {
                out.left = val.get<bool>();
                out.omittedFields_.reset(NativeFrameEntity2DTouching::kOmitted_left);
            }
        }
        else if (key == "right") {
            if (val.is_boolean()) {
                out.right = val.get<bool>();
                out.omittedFields_.reset(NativeFrameEntity2DTouching::kOmitted_right);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeFrameEntity2DTouching(const NativeFrameEntity2DTouching& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeFrameEntity2DTouching::kOmitted_up)) {
        obj["up"] = nlohmann::json(value.up);
    }
    if (!value.omittedFields_.test(NativeFrameEntity2DTouching::kOmitted_down)) {
        obj["down"] = nlohmann::json(value.down);
    }
    if (!value.omittedFields_.test(NativeFrameEntity2DTouching::kOmitted_left)) {
        obj["left"] = nlohmann::json(value.left);
    }
    if (!value.omittedFields_.test(NativeFrameEntity2DTouching::kOmitted_right)) {
        obj["right"] = nlohmann::json(value.right);
    }
    return obj;
}

nlohmann::json toJson(const NativeFrameEntity2DTouching& value) { return toJson_NativeFrameEntity2DTouching(value); }

NativeFrameEntity2D fromJson_NativeFrameEntity2D(const nlohmann::json& obj) {
    NativeFrameEntity2D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeFrameEntity2D::kOmitted_id);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(NativeFrameEntity2D::kOmitted_name);
            }
        }
        else if (key == "parentId") {
            if (val.is_string()) {
                out.parentId = val.get<std::string>();
            }
        }
        else if (key == "prefabId") {
            if (val.is_string()) {
                out.prefabId = val.get<std::string>();
            }
        }
        else if (key == "prefabOverrides") {
            if (val.is_array()) {
                out.prefabOverrides = [&]() { std::vector<NativeGame2dPrefabOverride> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dPrefabOverride(el)); } return v; }();
                out.omittedFields_.reset(NativeFrameEntity2D::kOmitted_prefabOverrides);
            }
        }
        else if (key == "transform") {
            if (val.is_object()) {
                out.transform = fromJson_NativeGame2dTransform(val);
                out.omittedFields_.reset(NativeFrameEntity2D::kOmitted_transform);
            }
        }
        else if (key == "body2d") {
            if (val.is_object()) {
                out.body2d = fromJson_NativeGame2dEntityBody2d(val);
            }
        }
        else if (key == "collider2d") {
            if (val.is_object()) {
                out.collider2d = fromJson_NativeGame2dEntityCollider2d(val);
            }
        }
        else if (key == "sprite") {
            if (val.is_object()) {
                out.sprite = fromJson_NativeGame2dEntitySprite(val);
            }
        }
        else if (key == "animator") {
            if (val.is_object()) {
                out.animator = fromJson_NativeGame2dEntityAnimator(val);
            }
        }
        else if (key == "tilemap") {
            if (val.is_object()) {
                out.tilemap = fromJson_NativeGame2dEntityTilemap(val);
            }
        }
        else if (key == "camera2d") {
            if (val.is_object()) {
                out.camera2d = fromJson_NativeGame2dEntityCamera2d(val);
            }
        }
        else if (key == "light2d") {
            if (val.is_object()) {
                out.light2d = fromJson_NativeGame2dEntityLight2d(val);
            }
        }
        else if (key == "gameplay") {
            if (val.is_object()) {
                out.gameplay = fromJson_NativeGameGameplay(val);
            }
        }
        else if (key == "playerSpawn") {
            if (val.is_object()) {
                out.playerSpawn = fromJson_NativeGamePlayerSpawn(val);
            }
        }
        else if (key == "replication") {
            if (val.is_object()) {
                out.replication = fromJson_NativeGameReplication(val);
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
                out.omittedFields_.reset(NativeFrameEntity2D::kOmitted_props);
            }
        }
        else if (key == "assetIds") {
            if (val.is_array()) {
                out.assetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(NativeFrameEntity2D::kOmitted_assetIds);
            }
        }
        else if (key == "behaviors") {
            if (val.is_array()) {
                out.behaviors = [&]() { std::vector<NativeGameBehavior> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameBehavior(el)); } return v; }();
                out.omittedFields_.reset(NativeFrameEntity2D::kOmitted_behaviors);
            }
        }
        else if (key == "grounded") {
            if (val.is_boolean()) {
                out.grounded = val.get<bool>();
            }
        }
        else if (key == "runtimeAge") {
            if (val.is_number()) {
                out.runtimeAge = detail::toInt64(val);
            }
        }
        else if (key == "spawnTick") {
            if (val.is_number()) {
                out.spawnTick = detail::toInt64(val);
            }
        }
        else if (key == "velocity") {
            if (val.is_object()) {
                out.velocity = fromJson_NativeGame2dVector(val);
            }
        }
        else if (key == "touching") {
            if (val.is_object()) {
                out.touching = fromJson_NativeFrameEntity2DTouching(val);
            }
        }
        else if (key == "animation") {
            if (val.is_string()) {
                out.animation = val.get<std::string>();
            }
        }
        else if (key == "animationTick") {
            if (val.is_number()) {
                out.animationTick = detail::toInt64(val);
            }
        }
        else if (key == "visualOverride") {
            if (val.is_object()) {
                out.visualOverride = fromJson_NativeGame2dVisualOverride(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeFrameEntity2D(const NativeFrameEntity2D& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeFrameEntity2D::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeFrameEntity2D::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (value.parentId.has_value()) {
        obj["parentId"] = nlohmann::json(*value.parentId);
    }
    if (value.prefabId.has_value()) {
        obj["prefabId"] = nlohmann::json(*value.prefabId);
    }
    if (!value.omittedFields_.test(NativeFrameEntity2D::kOmitted_prefabOverrides)) {
        obj["prefabOverrides"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.prefabOverrides)) { a.push_back(toJson_NativeGame2dPrefabOverride(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrameEntity2D::kOmitted_transform)) {
        obj["transform"] = toJson_NativeGame2dTransform(value.transform);
    }
    if (value.body2d.has_value()) {
        obj["body2d"] = toJson_NativeGame2dEntityBody2d(*value.body2d);
    }
    if (value.collider2d.has_value()) {
        obj["collider2d"] = toJson_NativeGame2dEntityCollider2d(*value.collider2d);
    }
    if (value.sprite.has_value()) {
        obj["sprite"] = toJson_NativeGame2dEntitySprite(*value.sprite);
    }
    if (value.animator.has_value()) {
        obj["animator"] = toJson_NativeGame2dEntityAnimator(*value.animator);
    }
    if (value.tilemap.has_value()) {
        obj["tilemap"] = toJson_NativeGame2dEntityTilemap(*value.tilemap);
    }
    if (value.camera2d.has_value()) {
        obj["camera2d"] = toJson_NativeGame2dEntityCamera2d(*value.camera2d);
    }
    if (value.light2d.has_value()) {
        obj["light2d"] = toJson_NativeGame2dEntityLight2d(*value.light2d);
    }
    if (value.gameplay.has_value()) {
        obj["gameplay"] = toJson_NativeGameGameplay(*value.gameplay);
    }
    if (value.playerSpawn.has_value()) {
        obj["playerSpawn"] = toJson_NativeGamePlayerSpawn(*value.playerSpawn);
    }
    if (value.replication.has_value()) {
        obj["replication"] = toJson_NativeGameReplication(*value.replication);
    }
    if (!value.omittedFields_.test(NativeFrameEntity2D::kOmitted_props)) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.props)) { o[mk] = toJson(mv); } return o; }();
    }
    if (!value.omittedFields_.test(NativeFrameEntity2D::kOmitted_assetIds)) {
        obj["assetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.assetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrameEntity2D::kOmitted_behaviors)) {
        obj["behaviors"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.behaviors)) { a.push_back(toJson_NativeGameBehavior(el)); } return a; }();
    }
    if (value.grounded.has_value()) {
        obj["grounded"] = nlohmann::json(*value.grounded);
    }
    if (value.runtimeAge.has_value()) {
        obj["runtimeAge"] = nlohmann::json(*value.runtimeAge);
    }
    if (value.spawnTick.has_value()) {
        obj["spawnTick"] = nlohmann::json(*value.spawnTick);
    }
    if (value.velocity.has_value()) {
        obj["velocity"] = toJson_NativeGame2dVector(*value.velocity);
    }
    if (value.touching.has_value()) {
        obj["touching"] = toJson_NativeFrameEntity2DTouching(*value.touching);
    }
    if (value.animation.has_value()) {
        obj["animation"] = nlohmann::json(*value.animation);
    }
    if (value.animationTick.has_value()) {
        obj["animationTick"] = nlohmann::json(*value.animationTick);
    }
    if (value.visualOverride.has_value()) {
        obj["visualOverride"] = toJson_NativeGame2dVisualOverride(*value.visualOverride);
    }
    return obj;
}

nlohmann::json toJson(const NativeFrameEntity2D& value) { return toJson_NativeFrameEntity2D(value); }

NativeFrame2DCamera fromJson_NativeFrame2DCamera(const nlohmann::json& obj) {
    NativeFrame2DCamera out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "zoom") {
            if (val.is_number()) {
                out.zoom = val.get<double>();
                out.omittedFields_.reset(NativeFrame2DCamera::kOmitted_zoom);
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(NativeFrame2DCamera::kOmitted_width);
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(NativeFrame2DCamera::kOmitted_height);
            }
        }
        else if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(NativeFrame2DCamera::kOmitted_x);
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(NativeFrame2DCamera::kOmitted_y);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeFrame2DCamera(const NativeFrame2DCamera& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeFrame2DCamera::kOmitted_zoom)) {
        obj["zoom"] = nlohmann::json(value.zoom);
    }
    if (!value.omittedFields_.test(NativeFrame2DCamera::kOmitted_width)) {
        obj["width"] = nlohmann::json(value.width);
    }
    if (!value.omittedFields_.test(NativeFrame2DCamera::kOmitted_height)) {
        obj["height"] = nlohmann::json(value.height);
    }
    if (!value.omittedFields_.test(NativeFrame2DCamera::kOmitted_x)) {
        obj["x"] = nlohmann::json(value.x);
    }
    if (!value.omittedFields_.test(NativeFrame2DCamera::kOmitted_y)) {
        obj["y"] = nlohmann::json(value.y);
    }
    return obj;
}

nlohmann::json toJson(const NativeFrame2DCamera& value) { return toJson_NativeFrame2DCamera(value); }

NativeFrame2DLightingOption1 fromJson_NativeFrame2DLightingOption1(const nlohmann::json& obj) {
    NativeFrame2DLightingOption1 out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        (void)key; (void)val;
    }
    return out;
}

nlohmann::json toJson_NativeFrame2DLightingOption1(const NativeFrame2DLightingOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    (void)value;
    return obj;
}

nlohmann::json toJson(const NativeFrame2DLightingOption1& value) { return toJson_NativeFrame2DLightingOption1(value); }

NativeFrame2DLighting fromJson_NativeFrame2DLighting(const nlohmann::json& val) {
    if (val.is_object()) { return fromJson_NativeGame2dSceneLighting(val); }
    if (val.is_object()) { return fromJson_NativeFrame2DLightingOption1(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeFrame2DLighting(const NativeFrame2DLighting& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGame2dSceneLighting>) {
            return toJson_NativeGame2dSceneLighting(item);
        }
        else if constexpr (std::is_same_v<T, NativeFrame2DLightingOption1>) {
            return toJson_NativeFrame2DLightingOption1(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeFrame2DLighting& val) { return toJson_NativeFrame2DLighting(val); }

NativeFrame2D fromJson_NativeFrame2D(const nlohmann::json& obj) {
    NativeFrame2D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(NativeFrame2D::kOmitted_tick);
            }
        }
        else if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(NativeFrame2D::kOmitted_generation);
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_sceneId);
            }
        }
        else if (key == "events") {
            if (val.is_array()) {
                out.events = [&]() { std::vector<NativeGameEvent> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameEvent(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_events);
            }
        }
        else if (key == "presentationEvents") {
            if (val.is_array()) {
                out.presentationEvents = [&]() { std::vector<NativePresentationEvent> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativePresentationEvent(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_presentationEvents);
            }
        }
        else if (key == "hostRequests") {
            if (val.is_array()) {
                out.hostRequests = [&]() { std::vector<NativeSaveRequest> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeSaveRequest(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_hostRequests);
            }
        }
        else if (key == "queryResults") {
            if (val.is_array()) {
                out.queryResults = [&]() { std::vector<NativeFrame2DQueryResultsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeFrame2DQueryResultsItem(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_queryResults);
            }
        }
        else if (key == "music") {
            if (val.is_array()) {
                out.music = [&]() { std::vector<NativePresentationEvent> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativePresentationEvent(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_music);
            }
        }
        else if (key == "score") {
            if (val.is_number()) {
                out.score = val.get<double>();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_score);
            }
        }
        else if (key == "health") {
            if (val.is_number()) {
                out.health = val.get<double>();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_health);
            }
        }
        else if (key == "logs") {
            if (val.is_array()) {
                out.logs = [&]() { std::vector<NativeFrame2DLogsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeFrame2DLogsItem(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_logs);
            }
        }
        else if (key == "hud") {
            if (val.is_array()) {
                out.hud = [&]() { std::vector<NativeGameHudWidget> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameHudWidget(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_hud);
            }
        }
        else if (key == "dimension") {
            if (val.is_string()) {
                out.dimension = val.get<std::string>();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_dimension);
            }
        }
        else if (key == "authoredOrder") {
            if (val.is_object()) {
                out.authoredOrder = [&]() { std::map<std::string, int64_t> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, detail::toInt64(mv)); } return m; }();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_authoredOrder);
            }
        }
        else if (key == "worldTransforms") {
            if (val.is_object()) {
                out.worldTransforms = [&]() { std::map<std::string, NativeGame2dTransform> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_NativeGame2dTransform(mv)); } return m; }();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_worldTransforms);
            }
        }
        else if (key == "entities") {
            if (val.is_array()) {
                out.entities = [&]() { std::vector<NativeFrameEntity2D> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeFrameEntity2D(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_entities);
            }
        }
        else if (key == "camera") {
            if (val.is_object()) {
                out.camera = fromJson_NativeFrame2DCamera(val);
                out.omittedFields_.reset(NativeFrame2D::kOmitted_camera);
            }
        }
        else if (key == "lighting") {
            out.lighting = fromJson_NativeFrame2DLighting(val);
            out.omittedFields_.reset(NativeFrame2D::kOmitted_lighting);
        }
        else if (key == "backgrounds") {
            if (val.is_array()) {
                out.backgrounds = [&]() { std::vector<NativeGame2dSceneBackgroundsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dSceneBackgroundsItem(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame2D::kOmitted_backgrounds);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeFrame2D(const NativeFrame2D& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_tick)) {
        obj["tick"] = nlohmann::json(value.tick);
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_generation)) {
        obj["generation"] = nlohmann::json(value.generation);
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_sceneId)) {
        obj["sceneId"] = nlohmann::json(value.sceneId);
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_events)) {
        obj["events"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.events)) { a.push_back(toJson_NativeGameEvent(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_presentationEvents)) {
        obj["presentationEvents"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.presentationEvents)) { a.push_back(toJson_NativePresentationEvent(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_hostRequests)) {
        obj["hostRequests"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.hostRequests)) { a.push_back(toJson_NativeSaveRequest(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_queryResults)) {
        obj["queryResults"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.queryResults)) { a.push_back(toJson_NativeFrame2DQueryResultsItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_music)) {
        obj["music"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.music)) { a.push_back(toJson_NativePresentationEvent(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_score)) {
        obj["score"] = nlohmann::json(value.score);
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_health)) {
        obj["health"] = nlohmann::json(value.health);
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_logs)) {
        obj["logs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.logs)) { a.push_back(toJson_NativeFrame2DLogsItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_hud)) {
        obj["hud"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.hud)) { a.push_back(toJson_NativeGameHudWidget(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_dimension)) {
        obj["dimension"] = nlohmann::json(value.dimension);
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_authoredOrder)) {
        obj["authoredOrder"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.authoredOrder)) { o[mk] = nlohmann::json(mv); } return o; }();
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_worldTransforms)) {
        obj["worldTransforms"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.worldTransforms)) { o[mk] = toJson_NativeGame2dTransform(mv); } return o; }();
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_entities)) {
        obj["entities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.entities)) { a.push_back(toJson_NativeFrameEntity2D(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_camera)) {
        obj["camera"] = toJson_NativeFrame2DCamera(value.camera);
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_lighting)) {
        obj["lighting"] = toJson_NativeFrame2DLighting(value.lighting);
    }
    if (!value.omittedFields_.test(NativeFrame2D::kOmitted_backgrounds)) {
        obj["backgrounds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.backgrounds)) { a.push_back(toJson_NativeGame2dSceneBackgroundsItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeFrame2D& value) { return toJson_NativeFrame2D(value); }

NativeGameUiFrameInsets fromJson_NativeGameUiFrameInsets(const nlohmann::json& obj) {
    NativeGameUiFrameInsets out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "top") {
            if (val.is_number()) {
                out.top = val.get<double>();
                out.omittedFields_.reset(NativeGameUiFrameInsets::kOmitted_top);
            }
        }
        else if (key == "right") {
            if (val.is_number()) {
                out.right = val.get<double>();
                out.omittedFields_.reset(NativeGameUiFrameInsets::kOmitted_right);
            }
        }
        else if (key == "bottom") {
            if (val.is_number()) {
                out.bottom = val.get<double>();
                out.omittedFields_.reset(NativeGameUiFrameInsets::kOmitted_bottom);
            }
        }
        else if (key == "left") {
            if (val.is_number()) {
                out.left = val.get<double>();
                out.omittedFields_.reset(NativeGameUiFrameInsets::kOmitted_left);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameUiFrameInsets(const NativeGameUiFrameInsets& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameUiFrameInsets::kOmitted_top)) {
        obj["top"] = nlohmann::json(value.top);
    }
    if (!value.omittedFields_.test(NativeGameUiFrameInsets::kOmitted_right)) {
        obj["right"] = nlohmann::json(value.right);
    }
    if (!value.omittedFields_.test(NativeGameUiFrameInsets::kOmitted_bottom)) {
        obj["bottom"] = nlohmann::json(value.bottom);
    }
    if (!value.omittedFields_.test(NativeGameUiFrameInsets::kOmitted_left)) {
        obj["left"] = nlohmann::json(value.left);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameUiFrameInsets& value) { return toJson_NativeGameUiFrameInsets(value); }

NativeGameUiFrame fromJson_NativeGameUiFrame(const nlohmann::json& obj) {
    NativeGameUiFrame out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "safeArea") {
            if (val.is_boolean()) {
                out.safeArea = val.get<bool>();
                out.omittedFields_.reset(NativeGameUiFrame::kOmitted_safeArea);
            }
        }
        else if (key == "focusNavigation") {
            if (val.is_boolean()) {
                out.focusNavigation = val.get<bool>();
                out.omittedFields_.reset(NativeGameUiFrame::kOmitted_focusNavigation);
            }
        }
        else if (key == "nodes") {
            if (val.is_array()) {
                out.nodes = [&]() { std::vector<NativeGameUiTreeNodesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameUiTreeNodesItem(el)); } return v; }();
                out.omittedFields_.reset(NativeGameUiFrame::kOmitted_nodes);
            }
        }
        else if (key == "focusId") {
            if (val.is_string()) {
                out.focusId = val.get<std::string>();
            }
        }
        else if (key == "insets") {
            if (val.is_object()) {
                out.insets = fromJson_NativeGameUiFrameInsets(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameUiFrame(const NativeGameUiFrame& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameUiFrame::kOmitted_safeArea)) {
        obj["safeArea"] = nlohmann::json(value.safeArea);
    }
    if (!value.omittedFields_.test(NativeGameUiFrame::kOmitted_focusNavigation)) {
        obj["focusNavigation"] = nlohmann::json(value.focusNavigation);
    }
    if (!value.omittedFields_.test(NativeGameUiFrame::kOmitted_nodes)) {
        obj["nodes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.nodes)) { a.push_back(toJson_NativeGameUiTreeNodesItem(el)); } return a; }();
    }
    if (value.focusId.has_value()) {
        obj["focusId"] = nlohmann::json(*value.focusId);
    }
    if (value.insets.has_value()) {
        obj["insets"] = toJson_NativeGameUiFrameInsets(*value.insets);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameUiFrame& value) { return toJson_NativeGameUiFrame(value); }

NativeGameParticleSample fromJson_NativeGameParticleSample(const nlohmann::json& obj) {
    NativeGameParticleSample out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleSample::kOmitted_entityId);
            }
        }
        else if (key == "emitterId") {
            if (val.is_string()) {
                out.emitterId = val.get<std::string>();
                out.omittedFields_.reset(NativeGameParticleSample::kOmitted_emitterId);
            }
        }
        else if (key == "position") {
            if ((val.is_array() && val.size() == 3)) {
                out.position = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameParticleSample::kOmitted_position);
            }
        }
        else if (key == "velocity") {
            if ((val.is_array() && val.size() == 3)) {
                out.velocity = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameParticleSample::kOmitted_velocity);
            }
        }
        else if (key == "color") {
            if ((val.is_array() && val.size() == 3)) {
                out.color = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(NativeGameParticleSample::kOmitted_color);
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleSample::kOmitted_opacity);
            }
        }
        else if (key == "life") {
            if (val.is_number()) {
                out.life = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleSample::kOmitted_life);
            }
        }
        else if (key == "size") {
            if (val.is_number()) {
                out.size = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleSample::kOmitted_size);
            }
        }
        else if (key == "rotation") {
            if (val.is_number()) {
                out.rotation = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleSample::kOmitted_rotation);
            }
        }
        else if (key == "age") {
            if (val.is_number()) {
                out.age = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleSample::kOmitted_age);
            }
        }
        else if (key == "lifetime") {
            if (val.is_number()) {
                out.lifetime = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleSample::kOmitted_lifetime);
            }
        }
        else if (key == "render") {
            out.render = fromJson_NativeGameParticleRender(val);
            out.omittedFields_.reset(NativeGameParticleSample::kOmitted_render);
        }
        else if (key == "blend") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameParticleSampleBlend(val.get_ref<const std::string&>())) {
                    out.blend = *parsed;
                    out.omittedFields_.reset(NativeGameParticleSample::kOmitted_blend);
                }
            }
        }
        else if (key == "unlit") {
            if (val.is_boolean()) {
                out.unlit = val.get<bool>();
                out.omittedFields_.reset(NativeGameParticleSample::kOmitted_unlit);
            }
        }
        else if (key == "softness") {
            if (val.is_number()) {
                out.softness = val.get<double>();
                out.omittedFields_.reset(NativeGameParticleSample::kOmitted_softness);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGameParticleSample(const NativeGameParticleSample& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_entityId)) {
        obj["entityId"] = nlohmann::json(value.entityId);
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_emitterId)) {
        obj["emitterId"] = nlohmann::json(value.emitterId);
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_position)) {
        obj["position"] = [&]() { const auto& tup = (value.position); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_velocity)) {
        obj["velocity"] = [&]() { const auto& tup = (value.velocity); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_color)) {
        obj["color"] = [&]() { const auto& tup = (value.color); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_opacity)) {
        obj["opacity"] = nlohmann::json(value.opacity);
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_life)) {
        obj["life"] = nlohmann::json(value.life);
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_size)) {
        obj["size"] = nlohmann::json(value.size);
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_rotation)) {
        obj["rotation"] = nlohmann::json(value.rotation);
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_age)) {
        obj["age"] = nlohmann::json(value.age);
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_lifetime)) {
        obj["lifetime"] = nlohmann::json(value.lifetime);
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_render)) {
        obj["render"] = toJson_NativeGameParticleRender(value.render);
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_blend)) {
        obj["blend"] = nlohmann::json(std::string(toJsonString(value.blend)));
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_unlit)) {
        obj["unlit"] = nlohmann::json(value.unlit);
    }
    if (!value.omittedFields_.test(NativeGameParticleSample::kOmitted_softness)) {
        obj["softness"] = nlohmann::json(value.softness);
    }
    return obj;
}

nlohmann::json toJson(const NativeGameParticleSample& value) { return toJson_NativeGameParticleSample(value); }

NativeFrameEntity3DVisualModel fromJson_NativeFrameEntity3DVisualModel(const nlohmann::json& obj) {
    NativeFrameEntity3DVisualModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(NativeFrameEntity3DVisualModel::kOmitted_kind);
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(NativeFrameEntity3DVisualModel::kOmitted_assetId);
            }
        }
        else if (key == "cameraRelative") {
            if (val.is_boolean()) {
                out.cameraRelative = val.get<bool>();
            }
        }
        else if (key == "castShadow") {
            if (val.is_boolean()) {
                out.castShadow = val.get<bool>();
            }
        }
        else if (key == "receiveShadow") {
            if (val.is_boolean()) {
                out.receiveShadow = val.get<bool>();
            }
        }
        else if (key == "animation") {
            if (val.is_number()) {
                out.animation = detail::toInt64(val);
            }
        }
        else if (key == "animationTime") {
            if (val.is_number()) {
                out.animationTime = val.get<double>();
            }
        }
        else if (key == "animationLoop") {
            if (val.is_boolean()) {
                out.animationLoop = val.get<bool>();
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeFrameEntity3DVisualModel(const NativeFrameEntity3DVisualModel& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeFrameEntity3DVisualModel::kOmitted_kind)) {
        obj["kind"] = nlohmann::json(value.kind);
    }
    if (!value.omittedFields_.test(NativeFrameEntity3DVisualModel::kOmitted_assetId)) {
        obj["assetId"] = nlohmann::json(value.assetId);
    }
    if (value.cameraRelative.has_value()) {
        obj["cameraRelative"] = nlohmann::json(*value.cameraRelative);
    }
    if (value.castShadow.has_value()) {
        obj["castShadow"] = nlohmann::json(*value.castShadow);
    }
    if (value.receiveShadow.has_value()) {
        obj["receiveShadow"] = nlohmann::json(*value.receiveShadow);
    }
    if (value.animation.has_value()) {
        obj["animation"] = nlohmann::json(*value.animation);
    }
    if (value.animationTime.has_value()) {
        obj["animationTime"] = nlohmann::json(*value.animationTime);
    }
    if (value.animationLoop.has_value()) {
        obj["animationLoop"] = nlohmann::json(*value.animationLoop);
    }
    return obj;
}

nlohmann::json toJson(const NativeFrameEntity3DVisualModel& value) { return toJson_NativeFrameEntity3DVisualModel(value); }

NativeFrameEntity3DVisual fromJson_NativeFrameEntity3DVisual(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "primitive") {
                return fromJson_NativeGameVisualPrimitive(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "model") {
                return fromJson_NativeFrameEntity3DVisualModel(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeFrameEntity3DVisual(const NativeFrameEntity3DVisual& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameVisualPrimitive>) {
            return toJson_NativeGameVisualPrimitive(item);
        }
        else if constexpr (std::is_same_v<T, NativeFrameEntity3DVisualModel>) {
            return toJson_NativeFrameEntity3DVisualModel(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeFrameEntity3DVisual& val) { return toJson_NativeFrameEntity3DVisual(val); }

NativeGame3dVisualOverride fromJson_NativeGame3dVisualOverride(const nlohmann::json& obj) {
    NativeGame3dVisualOverride out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "rotation") {
            if ((val.is_array() && val.size() == 4)) {
                out.rotation = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(NativeGame3dVisualOverride::kOmitted_rotation);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeGame3dVisualOverride(const NativeGame3dVisualOverride& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeGame3dVisualOverride::kOmitted_rotation)) {
        obj["rotation"] = [&]() { const auto& tup = (value.rotation); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeGame3dVisualOverride& value) { return toJson_NativeGame3dVisualOverride(value); }

NativeFrameEntity3D fromJson_NativeFrameEntity3D(const nlohmann::json& obj) {
    NativeFrameEntity3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(NativeFrameEntity3D::kOmitted_id);
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(NativeFrameEntity3D::kOmitted_name);
            }
        }
        else if (key == "parentId") {
            if (val.is_string()) {
                out.parentId = val.get<std::string>();
            }
        }
        else if (key == "prefabId") {
            if (val.is_string()) {
                out.prefabId = val.get<std::string>();
            }
        }
        else if (key == "prefabOverrides") {
            if (val.is_array()) {
                out.prefabOverrides = [&]() { std::vector<NativeGamePrefabOverride> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGamePrefabOverride(el)); } return v; }();
                out.omittedFields_.reset(NativeFrameEntity3D::kOmitted_prefabOverrides);
            }
        }
        else if (key == "body") {
            if (val.is_object()) {
                out.body = fromJson_NativeGameBody(val);
            }
        }
        else if (key == "collider") {
            out.collider = fromJson_NativeGameCollider(val);
        }
        else if (key == "character") {
            if (val.is_object()) {
                out.character = fromJson_NativeGameCharacter(val);
            }
        }
        else if (key == "gameplay") {
            if (val.is_object()) {
                out.gameplay = fromJson_NativeGameGameplay(val);
            }
        }
        else if (key == "visual") {
            out.visual = fromJson_NativeFrameEntity3DVisual(val);
        }
        else if (key == "camera3d") {
            if (val.is_object()) {
                out.camera3d = fromJson_NativeGameCamera3D(val);
            }
        }
        else if (key == "animator3d") {
            if (val.is_object()) {
                out.animator3d = fromJson_NativeGameAnimator3D(val);
            }
        }
        else if (key == "light3d") {
            out.light3d = fromJson_NativeGameLight3D(val);
        }
        else if (key == "decal3d") {
            if (val.is_object()) {
                out.decal3d = fromJson_NativeGameDecal3D(val);
            }
        }
        else if (key == "particles") {
            if (val.is_object()) {
                out.particles = fromJson_NativeGameParticles(val);
            }
        }
        else if (key == "transform") {
            if (val.is_object()) {
                out.transform = fromJson_NativeGameTransform(val);
                out.omittedFields_.reset(NativeFrameEntity3D::kOmitted_transform);
            }
        }
        else if (key == "playerSpawn") {
            if (val.is_object()) {
                out.playerSpawn = fromJson_NativeGamePlayerSpawn(val);
            }
        }
        else if (key == "replication") {
            if (val.is_object()) {
                out.replication = fromJson_NativeGameReplication(val);
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, OpaqueJson> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_OpaqueJson(mv)); } return m; }();
                out.omittedFields_.reset(NativeFrameEntity3D::kOmitted_props);
            }
        }
        else if (key == "assetIds") {
            if (val.is_array()) {
                out.assetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(NativeFrameEntity3D::kOmitted_assetIds);
            }
        }
        else if (key == "behaviors") {
            if (val.is_array()) {
                out.behaviors = [&]() { std::vector<NativeGameBehavior> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameBehavior(el)); } return v; }();
                out.omittedFields_.reset(NativeFrameEntity3D::kOmitted_behaviors);
            }
        }
        else if (key == "grounded") {
            if (val.is_boolean()) {
                out.grounded = val.get<bool>();
            }
        }
        else if (key == "runtimeAge") {
            if (val.is_number()) {
                out.runtimeAge = detail::toInt64(val);
            }
        }
        else if (key == "spawnTick") {
            if (val.is_number()) {
                out.spawnTick = detail::toInt64(val);
            }
        }
        else if (key == "velocity") {
            if ((val.is_array() && val.size() == 3)) {
                out.velocity = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
            }
        }
        else if (key == "visualOverride") {
            if (val.is_object()) {
                out.visualOverride = fromJson_NativeGame3dVisualOverride(val);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeFrameEntity3D(const NativeFrameEntity3D& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeFrameEntity3D::kOmitted_id)) {
        obj["id"] = nlohmann::json(value.id);
    }
    if (!value.omittedFields_.test(NativeFrameEntity3D::kOmitted_name)) {
        obj["name"] = nlohmann::json(value.name);
    }
    if (value.parentId.has_value()) {
        obj["parentId"] = nlohmann::json(*value.parentId);
    }
    if (value.prefabId.has_value()) {
        obj["prefabId"] = nlohmann::json(*value.prefabId);
    }
    if (!value.omittedFields_.test(NativeFrameEntity3D::kOmitted_prefabOverrides)) {
        obj["prefabOverrides"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.prefabOverrides)) { a.push_back(toJson_NativeGamePrefabOverride(el)); } return a; }();
    }
    if (value.body.has_value()) {
        obj["body"] = toJson_NativeGameBody(*value.body);
    }
    if (value.collider.has_value()) {
        obj["collider"] = toJson_NativeGameCollider(*value.collider);
    }
    if (value.character.has_value()) {
        obj["character"] = toJson_NativeGameCharacter(*value.character);
    }
    if (value.gameplay.has_value()) {
        obj["gameplay"] = toJson_NativeGameGameplay(*value.gameplay);
    }
    if (value.visual.has_value()) {
        obj["visual"] = toJson_NativeFrameEntity3DVisual(*value.visual);
    }
    if (value.camera3d.has_value()) {
        obj["camera3d"] = toJson_NativeGameCamera3D(*value.camera3d);
    }
    if (value.animator3d.has_value()) {
        obj["animator3d"] = toJson_NativeGameAnimator3D(*value.animator3d);
    }
    if (value.light3d.has_value()) {
        obj["light3d"] = toJson_NativeGameLight3D(*value.light3d);
    }
    if (value.decal3d.has_value()) {
        obj["decal3d"] = toJson_NativeGameDecal3D(*value.decal3d);
    }
    if (value.particles.has_value()) {
        obj["particles"] = toJson_NativeGameParticles(*value.particles);
    }
    if (!value.omittedFields_.test(NativeFrameEntity3D::kOmitted_transform)) {
        obj["transform"] = toJson_NativeGameTransform(value.transform);
    }
    if (value.playerSpawn.has_value()) {
        obj["playerSpawn"] = toJson_NativeGamePlayerSpawn(*value.playerSpawn);
    }
    if (value.replication.has_value()) {
        obj["replication"] = toJson_NativeGameReplication(*value.replication);
    }
    if (!value.omittedFields_.test(NativeFrameEntity3D::kOmitted_props)) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.props)) { o[mk] = toJson(mv); } return o; }();
    }
    if (!value.omittedFields_.test(NativeFrameEntity3D::kOmitted_assetIds)) {
        obj["assetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.assetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrameEntity3D::kOmitted_behaviors)) {
        obj["behaviors"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.behaviors)) { a.push_back(toJson_NativeGameBehavior(el)); } return a; }();
    }
    if (value.grounded.has_value()) {
        obj["grounded"] = nlohmann::json(*value.grounded);
    }
    if (value.runtimeAge.has_value()) {
        obj["runtimeAge"] = nlohmann::json(*value.runtimeAge);
    }
    if (value.spawnTick.has_value()) {
        obj["spawnTick"] = nlohmann::json(*value.spawnTick);
    }
    if (value.velocity.has_value()) {
        obj["velocity"] = [&]() { const auto& tup = (*value.velocity); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (value.visualOverride.has_value()) {
        obj["visualOverride"] = toJson_NativeGame3dVisualOverride(*value.visualOverride);
    }
    return obj;
}

nlohmann::json toJson(const NativeFrameEntity3D& value) { return toJson_NativeFrameEntity3D(value); }

NativeFrame3DCameraOption1 fromJson_NativeFrame3DCameraOption1(const nlohmann::json& obj) {
    NativeFrame3DCameraOption1 out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        (void)key; (void)val;
    }
    return out;
}

nlohmann::json toJson_NativeFrame3DCameraOption1(const NativeFrame3DCameraOption1& value) {
    nlohmann::json obj = nlohmann::json::object();
    (void)value;
    return obj;
}

nlohmann::json toJson(const NativeFrame3DCameraOption1& value) { return toJson_NativeFrame3DCameraOption1(value); }

NativeFrame3DCamera fromJson_NativeFrame3DCamera(const nlohmann::json& val) {
    if (val.is_object()) { return fromJson_NativeGameFixedCamera(val); }
    if (val.is_object()) { return fromJson_NativeFrame3DCameraOption1(val); }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeFrame3DCamera(const NativeFrame3DCamera& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameFixedCamera>) {
            return toJson_NativeGameFixedCamera(item);
        }
        else if constexpr (std::is_same_v<T, NativeFrame3DCameraOption1>) {
            return toJson_NativeFrame3DCameraOption1(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeFrame3DCamera& val) { return toJson_NativeFrame3DCamera(val); }

NativeFrame3DLighting fromJson_NativeFrame3DLighting(const nlohmann::json& obj) {
    NativeFrame3DLighting out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        (void)key; (void)val;
    }
    return out;
}

nlohmann::json toJson_NativeFrame3DLighting(const NativeFrame3DLighting& value) {
    nlohmann::json obj = nlohmann::json::object();
    (void)value;
    return obj;
}

nlohmann::json toJson(const NativeFrame3DLighting& value) { return toJson_NativeFrame3DLighting(value); }

NativeFrame3D fromJson_NativeFrame3D(const nlohmann::json& obj) {
    NativeFrame3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(NativeFrame3D::kOmitted_tick);
            }
        }
        else if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(NativeFrame3D::kOmitted_generation);
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_sceneId);
            }
        }
        else if (key == "events") {
            if (val.is_array()) {
                out.events = [&]() { std::vector<NativeGameEvent> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameEvent(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_events);
            }
        }
        else if (key == "presentationEvents") {
            if (val.is_array()) {
                out.presentationEvents = [&]() { std::vector<NativePresentationEvent> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativePresentationEvent(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_presentationEvents);
            }
        }
        else if (key == "hostRequests") {
            if (val.is_array()) {
                out.hostRequests = [&]() { std::vector<NativeSaveRequest> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeSaveRequest(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_hostRequests);
            }
        }
        else if (key == "queryResults") {
            if (val.is_array()) {
                out.queryResults = [&]() { std::vector<NativeFrame2DQueryResultsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeFrame2DQueryResultsItem(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_queryResults);
            }
        }
        else if (key == "music") {
            if (val.is_array()) {
                out.music = [&]() { std::vector<NativePresentationEvent> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativePresentationEvent(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_music);
            }
        }
        else if (key == "score") {
            if (val.is_number()) {
                out.score = val.get<double>();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_score);
            }
        }
        else if (key == "health") {
            if (val.is_number()) {
                out.health = val.get<double>();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_health);
            }
        }
        else if (key == "logs") {
            if (val.is_array()) {
                out.logs = [&]() { std::vector<NativeFrame2DLogsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeFrame2DLogsItem(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_logs);
            }
        }
        else if (key == "hud") {
            if (val.is_array()) {
                out.hud = [&]() { std::vector<NativeGameHudWidget> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameHudWidget(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_hud);
            }
        }
        else if (key == "dimension") {
            if (val.is_string()) {
                out.dimension = val.get<std::string>();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_dimension);
            }
        }
        else if (key == "environment") {
            if (val.is_object()) {
                out.environment = fromJson_NativeGameEnvironment3D(val);
            }
        }
        else if (key == "presentation") {
            if (val.is_object()) {
                out.presentation = fromJson_NativeGamePresentation(val);
            }
        }
        else if (key == "ui") {
            if (val.is_object()) {
                out.ui = fromJson_NativeGameUiFrame(val);
            }
        }
        else if (key == "particles") {
            if (val.is_array()) {
                out.particles = [&]() { std::vector<NativeGameParticleSample> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameParticleSample(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_particles);
            }
        }
        else if (key == "authoredOrder") {
            if (val.is_object()) {
                out.authoredOrder = [&]() { std::map<std::string, int64_t> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, detail::toInt64(mv)); } return m; }();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_authoredOrder);
            }
        }
        else if (key == "worldTransforms") {
            if (val.is_object()) {
                out.worldTransforms = [&]() { std::map<std::string, NativeGameTransform> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, fromJson_NativeGameTransform(mv)); } return m; }();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_worldTransforms);
            }
        }
        else if (key == "entities") {
            if (val.is_array()) {
                out.entities = [&]() { std::vector<NativeFrameEntity3D> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeFrameEntity3D(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_entities);
            }
        }
        else if (key == "camera") {
            out.camera = fromJson_NativeFrame3DCamera(val);
            out.omittedFields_.reset(NativeFrame3D::kOmitted_camera);
        }
        else if (key == "lighting") {
            if (val.is_object()) {
                out.lighting = fromJson_NativeFrame3DLighting(val);
                out.omittedFields_.reset(NativeFrame3D::kOmitted_lighting);
            }
        }
        else if (key == "backgrounds") {
            if (val.is_array()) {
                out.backgrounds = [&]() { std::vector<NativeGame2dSceneBackgroundsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dSceneBackgroundsItem(el)); } return v; }();
                out.omittedFields_.reset(NativeFrame3D::kOmitted_backgrounds);
            }
        }
    }
    return out;
}

nlohmann::json toJson_NativeFrame3D(const NativeFrame3D& value) {
    nlohmann::json obj = nlohmann::json::object();
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_tick)) {
        obj["tick"] = nlohmann::json(value.tick);
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_generation)) {
        obj["generation"] = nlohmann::json(value.generation);
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_sceneId)) {
        obj["sceneId"] = nlohmann::json(value.sceneId);
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_events)) {
        obj["events"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.events)) { a.push_back(toJson_NativeGameEvent(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_presentationEvents)) {
        obj["presentationEvents"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.presentationEvents)) { a.push_back(toJson_NativePresentationEvent(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_hostRequests)) {
        obj["hostRequests"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.hostRequests)) { a.push_back(toJson_NativeSaveRequest(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_queryResults)) {
        obj["queryResults"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.queryResults)) { a.push_back(toJson_NativeFrame2DQueryResultsItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_music)) {
        obj["music"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.music)) { a.push_back(toJson_NativePresentationEvent(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_score)) {
        obj["score"] = nlohmann::json(value.score);
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_health)) {
        obj["health"] = nlohmann::json(value.health);
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_logs)) {
        obj["logs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.logs)) { a.push_back(toJson_NativeFrame2DLogsItem(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_hud)) {
        obj["hud"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.hud)) { a.push_back(toJson_NativeGameHudWidget(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_dimension)) {
        obj["dimension"] = nlohmann::json(value.dimension);
    }
    if (value.environment.has_value()) {
        obj["environment"] = toJson_NativeGameEnvironment3D(*value.environment);
    }
    if (value.presentation.has_value()) {
        obj["presentation"] = toJson_NativeGamePresentation(*value.presentation);
    }
    if (value.ui.has_value()) {
        obj["ui"] = toJson_NativeGameUiFrame(*value.ui);
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_particles)) {
        obj["particles"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.particles)) { a.push_back(toJson_NativeGameParticleSample(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_authoredOrder)) {
        obj["authoredOrder"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.authoredOrder)) { o[mk] = nlohmann::json(mv); } return o; }();
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_worldTransforms)) {
        obj["worldTransforms"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (value.worldTransforms)) { o[mk] = toJson_NativeGameTransform(mv); } return o; }();
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_entities)) {
        obj["entities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.entities)) { a.push_back(toJson_NativeFrameEntity3D(el)); } return a; }();
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_camera)) {
        obj["camera"] = toJson_NativeFrame3DCamera(value.camera);
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_lighting)) {
        obj["lighting"] = toJson_NativeFrame3DLighting(value.lighting);
    }
    if (!value.omittedFields_.test(NativeFrame3D::kOmitted_backgrounds)) {
        obj["backgrounds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (value.backgrounds)) { a.push_back(toJson_NativeGame2dSceneBackgroundsItem(el)); } return a; }();
    }
    return obj;
}

nlohmann::json toJson(const NativeFrame3D& value) { return toJson_NativeFrame3D(value); }

NativeFrame fromJson_NativeFrame(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("dimension");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "2d") {
                return fromJson_NativeFrame2D(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "3d") {
                return fromJson_NativeFrame3D(val);
            }
        }
    }
    return fromJson_OpaqueJson(val);
}

nlohmann::json toJson_NativeFrame(const NativeFrame& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeFrame2D>) {
            return toJson_NativeFrame2D(item);
        }
        else if constexpr (std::is_same_v<T, NativeFrame3D>) {
            return toJson_NativeFrame3D(item);
        }
        else if constexpr (std::is_same_v<T, OpaqueJson>) {
            return toJson(item);
        }
        return nlohmann::json(nullptr);
    }, val);
}

nlohmann::json toJson(const NativeFrame& val) { return toJson_NativeFrame(val); }

}  // namespace nodetool::game::schema
