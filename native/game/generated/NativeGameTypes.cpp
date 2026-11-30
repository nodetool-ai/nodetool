// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/src/native-game.ts
// Regenerate with: npx tsx packages/protocol/scripts/generate-native-game-cpp.ts

#include "NativeGameTypes.h"

#include <cctype>
#include <cmath>

namespace nodetool::game::schema {

namespace detail {
[[maybe_unused]] inline std::string trimString(std::string_view sv) {
    size_t start = 0;
    while (start < sv.size() && std::isspace(static_cast<unsigned char>(sv[start]))) ++start;
    size_t end = sv.size();
    while (end > start && std::isspace(static_cast<unsigned char>(sv[end - 1]))) --end;
    return std::string(sv.substr(start, end - start));
}
[[maybe_unused]] inline int64_t toInt64(const nlohmann::json& v) {
    if (v.is_number_integer()) return v.get<int64_t>();
    if (v.is_number_unsigned()) return static_cast<int64_t>(v.get<uint64_t>());
    return static_cast<int64_t>(v.get<double>());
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

NativeGameEnvironment3DAmbient NativeGameEnvironment3DAmbient::fromJson(const nlohmann::json& obj) {
    NativeGameEnvironment3DAmbient out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEnvironment3DAmbient::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["color"] = nlohmann::json(color);
    }
    if (!omittedFields_.test(1)) {
        obj["intensity"] = nlohmann::json(intensity);
    }
    return obj;
}

NativeGameEnvironment3DFog NativeGameEnvironment3DFog::fromJson(const nlohmann::json& obj) {
    NativeGameEnvironment3DFog out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "density") {
            if (val.is_number()) {
                out.density = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "baseHeight") {
            if (val.is_number()) {
                out.baseHeight = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "heightFalloff") {
            if (val.is_number()) {
                out.heightFalloff = val.get<double>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "maxOpacity") {
            if (val.is_number()) {
                out.maxOpacity = val.get<double>();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEnvironment3DFog::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["color"] = nlohmann::json(color);
    }
    if (!omittedFields_.test(2)) {
        obj["density"] = nlohmann::json(density);
    }
    if (!omittedFields_.test(3)) {
        obj["baseHeight"] = nlohmann::json(baseHeight);
    }
    if (!omittedFields_.test(4)) {
        obj["heightFalloff"] = nlohmann::json(heightFalloff);
    }
    if (!omittedFields_.test(5)) {
        obj["maxOpacity"] = nlohmann::json(maxOpacity);
    }
    return obj;
}

NativeGameEnvironment3DShadowsMapSize fromJson_NativeGameEnvironment3DShadowsMapSize(const nlohmann::json& val) {
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    if (val.is_number()) { return detail::toInt64(val); }
    return val;
}

nlohmann::json toJson_NativeGameEnvironment3DShadowsMapSize(const NativeGameEnvironment3DShadowsMapSize& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, int64_t>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameEnvironment3DShadowsCascades NativeGameEnvironment3DShadowsCascades::fromJson(const nlohmann::json& obj) {
    NativeGameEnvironment3DShadowsCascades out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "split") {
            if (val.is_number()) {
                out.split = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "maxDistance") {
            if (val.is_number()) {
                out.maxDistance = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEnvironment3DShadowsCascades::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["count"] = nlohmann::json(count);
    }
    if (!omittedFields_.test(1)) {
        obj["split"] = nlohmann::json(split);
    }
    if (!omittedFields_.test(2)) {
        obj["maxDistance"] = nlohmann::json(maxDistance);
    }
    return obj;
}

NativeGameEnvironment3DShadows NativeGameEnvironment3DShadows::fromJson(const nlohmann::json& obj) {
    NativeGameEnvironment3DShadows out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "enabled") {
            if (val.is_boolean()) {
                out.enabled = val.get<bool>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "mapSize") {
            out.mapSize = fromJson_NativeGameEnvironment3DShadowsMapSize(val);
            out.omittedFields_.reset(1);
        }
        else if (key == "extent") {
            if (val.is_number()) {
                out.extent = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "cascades") {
            if (val.is_object()) {
                out.cascades = NativeGameEnvironment3DShadowsCascades::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEnvironment3DShadows::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["enabled"] = nlohmann::json(enabled);
    }
    if (!omittedFields_.test(1)) {
        obj["mapSize"] = toJson_NativeGameEnvironment3DShadowsMapSize(mapSize);
    }
    if (!omittedFields_.test(2)) {
        obj["extent"] = nlohmann::json(extent);
    }
    if (cascades.has_value()) {
        obj["cascades"] = (*cascades).toJson();
    }
    return obj;
}

NativeGameEnvironment3DSkyColor NativeGameEnvironment3DSkyColor::fromJson(const nlohmann::json& obj) {
    NativeGameEnvironment3DSkyColor out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEnvironment3DSkyColor::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    return obj;
}

NativeGameEnvironment3DSkyProcedural NativeGameEnvironment3DSkyProcedural::fromJson(const nlohmann::json& obj) {
    NativeGameEnvironment3DSkyProcedural out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sunEntityId") {
            if (val.is_string()) {
                out.sunEntityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "turbidity") {
            if (val.is_number()) {
                out.turbidity = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "rayleigh") {
            if (val.is_number()) {
                out.rayleigh = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "groundColor") {
            if (val.is_string()) {
                out.groundColor = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEnvironment3DSkyProcedural::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (sunEntityId.has_value()) {
        obj["sunEntityId"] = nlohmann::json(*sunEntityId);
    }
    if (!omittedFields_.test(1)) {
        obj["turbidity"] = nlohmann::json(turbidity);
    }
    if (!omittedFields_.test(2)) {
        obj["rayleigh"] = nlohmann::json(rayleigh);
    }
    if (!omittedFields_.test(3)) {
        obj["groundColor"] = nlohmann::json(groundColor);
    }
    if (!omittedFields_.test(4)) {
        obj["intensity"] = nlohmann::json(intensity);
    }
    return obj;
}

NativeGameEnvironment3DSky fromJson_NativeGameEnvironment3DSky(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "color") {
                return NativeGameEnvironment3DSkyColor::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "procedural") {
                return NativeGameEnvironment3DSkyProcedural::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeGameEnvironment3DSky(const NativeGameEnvironment3DSky& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameEnvironment3DSkyColor>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameEnvironment3DSkyProcedural>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameEnvironment3DPostProcessingBloom NativeGameEnvironment3DPostProcessingBloom::fromJson(const nlohmann::json& obj) {
    NativeGameEnvironment3DPostProcessingBloom out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "threshold") {
            if (val.is_number()) {
                out.threshold = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "softness") {
            if (val.is_number()) {
                out.softness = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEnvironment3DPostProcessingBloom::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["threshold"] = nlohmann::json(threshold);
    }
    if (!omittedFields_.test(1)) {
        obj["softness"] = nlohmann::json(softness);
    }
    if (!omittedFields_.test(2)) {
        obj["radius"] = nlohmann::json(radius);
    }
    if (!omittedFields_.test(3)) {
        obj["intensity"] = nlohmann::json(intensity);
    }
    return obj;
}

NativeGameEnvironment3DPostProcessingVignette NativeGameEnvironment3DPostProcessingVignette::fromJson(const nlohmann::json& obj) {
    NativeGameEnvironment3DPostProcessingVignette out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "softness") {
            if (val.is_number()) {
                out.softness = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEnvironment3DPostProcessingVignette::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["intensity"] = nlohmann::json(intensity);
    }
    if (!omittedFields_.test(1)) {
        obj["radius"] = nlohmann::json(radius);
    }
    if (!omittedFields_.test(2)) {
        obj["softness"] = nlohmann::json(softness);
    }
    return obj;
}

NativeGameEnvironment3DPostProcessing NativeGameEnvironment3DPostProcessing::fromJson(const nlohmann::json& obj) {
    NativeGameEnvironment3DPostProcessing out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "enabled") {
            if (val.is_boolean()) {
                out.enabled = val.get<bool>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "exposure") {
            if (val.is_number()) {
                out.exposure = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "toneMapping") {
            if (val.is_string()) {
                out.toneMapping = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "bloom") {
            if (val.is_object()) {
                out.bloom = NativeGameEnvironment3DPostProcessingBloom::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "vignette") {
            if (val.is_object()) {
                out.vignette = NativeGameEnvironment3DPostProcessingVignette::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "antialias") {
            if (val.is_string()) {
                out.antialias = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEnvironment3DPostProcessing::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["enabled"] = nlohmann::json(enabled);
    }
    if (!omittedFields_.test(1)) {
        obj["exposure"] = nlohmann::json(exposure);
    }
    if (!omittedFields_.test(2)) {
        obj["toneMapping"] = nlohmann::json(toneMapping);
    }
    if (bloom.has_value()) {
        obj["bloom"] = (*bloom).toJson();
    }
    if (vignette.has_value()) {
        obj["vignette"] = (*vignette).toJson();
    }
    if (!omittedFields_.test(3)) {
        obj["antialias"] = nlohmann::json(antialias);
    }
    return obj;
}

NativeGameEnvironment3D NativeGameEnvironment3D::fromJson(const nlohmann::json& obj) {
    NativeGameEnvironment3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "background") {
            if (val.is_string()) {
                out.background = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "ambient") {
            if (val.is_object()) {
                out.ambient = NativeGameEnvironment3DAmbient::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "fog") {
            if (val.is_object()) {
                out.fog = NativeGameEnvironment3DFog::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "shadows") {
            if (val.is_object()) {
                out.shadows = NativeGameEnvironment3DShadows::fromJson(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sky") {
            out.sky = fromJson_NativeGameEnvironment3DSky(val);
        }
        else if (key == "postProcessing") {
            if (val.is_object()) {
                out.postProcessing = NativeGameEnvironment3DPostProcessing::fromJson(val);
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEnvironment3D::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["background"] = nlohmann::json(background);
    }
    if (!omittedFields_.test(1)) {
        obj["ambient"] = (ambient).toJson();
    }
    if (fog.has_value()) {
        obj["fog"] = (*fog).toJson();
    }
    if (!omittedFields_.test(2)) {
        obj["shadows"] = (shadows).toJson();
    }
    if (sky.has_value()) {
        obj["sky"] = toJson_NativeGameEnvironment3DSky(*sky);
    }
    if (!omittedFields_.test(3)) {
        obj["postProcessing"] = (postProcessing).toJson();
    }
    return obj;
}

NativeGameTransform NativeGameTransform::fromJson(const nlohmann::json& obj) {
    NativeGameTransform out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "position") {
            if ((val.is_array() && val.size() == 3)) {
                out.position = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "rotation") {
            if ((val.is_array() && val.size() == 4)) {
                out.rotation = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scale") {
            if ((val.is_array() && val.size() == 3)) {
                out.scale = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameTransform::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["position"] = [&]() { const auto& tup = (position); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!omittedFields_.test(1)) {
        obj["rotation"] = [&]() { const auto& tup = (rotation); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    if (!omittedFields_.test(2)) {
        obj["scale"] = [&]() { const auto& tup = (scale); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

NativeGameBehavior NativeGameBehavior::fromJson(const nlohmann::json& obj) {
    NativeGameBehavior out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scriptId") {
            if (val.is_string()) {
                out.scriptId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, nlohmann::json> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv); } return m; }();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "maxCommands") {
            if (val.is_number()) {
                out.maxCommands = detail::toInt64(val);
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "maxTickMs") {
            if (val.is_number()) {
                out.maxTickMs = val.get<double>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "maxStateBytes") {
            if (val.is_number()) {
                out.maxStateBytes = detail::toInt64(val);
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "maxTimers") {
            if (val.is_number()) {
                out.maxTimers = detail::toInt64(val);
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameBehavior::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["scriptId"] = nlohmann::json(scriptId);
    }
    if (!omittedFields_.test(2)) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (props)) { o[mk] = mv; } return o; }();
    }
    if (!omittedFields_.test(3)) {
        obj["maxCommands"] = nlohmann::json(maxCommands);
    }
    if (!omittedFields_.test(4)) {
        obj["maxTickMs"] = nlohmann::json(maxTickMs);
    }
    if (!omittedFields_.test(5)) {
        obj["maxStateBytes"] = nlohmann::json(maxStateBytes);
    }
    if (!omittedFields_.test(6)) {
        obj["maxTimers"] = nlohmann::json(maxTimers);
    }
    return obj;
}

NativeGamePrefabOverride NativeGamePrefabOverride::fromJson(const nlohmann::json& obj) {
    NativeGamePrefabOverride out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "transform") {
            if (val.is_object()) {
                out.transform = NativeGameTransform::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, nlohmann::json> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv); } return m; }();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "behaviors") {
            if (val.is_array()) {
                out.behaviors = [&]() { std::vector<NativeGameBehavior> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameBehavior::fromJson(el)); } return v; }();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assetIds") {
            if (val.is_array()) {
                out.assetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGamePrefabOverride::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["entityId"] = nlohmann::json(entityId);
    }
    if (name.has_value()) {
        obj["name"] = nlohmann::json(*name);
    }
    if (transform.has_value()) {
        obj["transform"] = (*transform).toJson();
    }
    if (props.has_value()) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*props)) { o[mk] = mv; } return o; }();
    }
    if (behaviors.has_value()) {
        obj["behaviors"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*behaviors)) { a.push_back((el).toJson()); } return a; }();
    }
    if (assetIds.has_value()) {
        obj["assetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*assetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

NativeGameBody NativeGameBody::fromJson(const nlohmann::json& obj) {
    NativeGameBody out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameBodyType(val.get_ref<const std::string&>())) {
                    out.type = *parsed;
                    out.omittedFields_.reset(0);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "mass") {
            if (val.is_number()) {
                out.mass = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "velocity") {
            if ((val.is_array() && val.size() == 3)) {
                out.velocity = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameBody::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["type"] = nlohmann::json(std::string(toJsonString(type)));
    }
    if (!omittedFields_.test(1)) {
        obj["mass"] = nlohmann::json(mass);
    }
    if (!omittedFields_.test(2)) {
        obj["velocity"] = [&]() { const auto& tup = (velocity); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

NativeGameColliderOption0 NativeGameColliderOption0::fromJson(const nlohmann::json& obj) {
    NativeGameColliderOption0 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "shape") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameColliderOption0Shape(val.get_ref<const std::string&>())) {
                    out.shape = *parsed;
                    out.omittedFields_.reset(0);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "halfExtents") {
            if ((val.is_array() && val.size() == 3)) {
                out.halfExtents = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "halfHeight") {
            if (val.is_number()) {
                out.halfHeight = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sensor") {
            if (val.is_boolean()) {
                out.sensor = val.get<bool>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "layer") {
            if (val.is_number()) {
                out.layer = detail::toInt64(val);
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "mask") {
            if (val.is_number()) {
                out.mask = detail::toInt64(val);
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameColliderOption0::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["shape"] = nlohmann::json(std::string(toJsonString(shape)));
    }
    if (!omittedFields_.test(1)) {
        obj["halfExtents"] = [&]() { const auto& tup = (halfExtents); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!omittedFields_.test(2)) {
        obj["radius"] = nlohmann::json(radius);
    }
    if (!omittedFields_.test(3)) {
        obj["halfHeight"] = nlohmann::json(halfHeight);
    }
    if (!omittedFields_.test(4)) {
        obj["sensor"] = nlohmann::json(sensor);
    }
    if (!omittedFields_.test(5)) {
        obj["layer"] = nlohmann::json(layer);
    }
    if (!omittedFields_.test(6)) {
        obj["mask"] = nlohmann::json(mask);
    }
    return obj;
}

NativeGameColliderOption1 NativeGameColliderOption1::fromJson(const nlohmann::json& obj) {
    NativeGameColliderOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "shape") {
            if (val.is_string()) {
                out.shape = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "vertices") {
            if (val.is_array()) {
                out.vertices = [&]() { std::vector<std::array<double, 3>> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(std::array<double, 3>{el.at(0).get<double>(), el.at(1).get<double>(), el.at(2).get<double>()}); } return v; }();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "indices") {
            if (val.is_array()) {
                out.indices = [&]() { std::vector<int64_t> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(detail::toInt64(el)); } return v; }();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sensor") {
            if (val.is_boolean()) {
                out.sensor = val.get<bool>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "layer") {
            if (val.is_number()) {
                out.layer = detail::toInt64(val);
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "mask") {
            if (val.is_number()) {
                out.mask = detail::toInt64(val);
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameColliderOption1::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["shape"] = nlohmann::json(shape);
    }
    if (!omittedFields_.test(1)) {
        obj["vertices"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (vertices)) { a.push_back([&]() { const auto& tup = (el); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }()); } return a; }();
    }
    if (!omittedFields_.test(2)) {
        obj["indices"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (indices)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!omittedFields_.test(3)) {
        obj["sensor"] = nlohmann::json(sensor);
    }
    if (!omittedFields_.test(4)) {
        obj["layer"] = nlohmann::json(layer);
    }
    if (!omittedFields_.test(5)) {
        obj["mask"] = nlohmann::json(mask);
    }
    return obj;
}

NativeGameCollider fromJson_NativeGameCollider(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("shape") && val.at("shape").is_string() && val.at("shape").get_ref<const std::string&>() == "mesh")) {
            return NativeGameColliderOption1::fromJson(val);
        }
    }
    if (val.is_object()) { return NativeGameColliderOption0::fromJson(val); }
    return val;
}

nlohmann::json toJson_NativeGameCollider(const NativeGameCollider& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameColliderOption0>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameColliderOption1>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameCharacter NativeGameCharacter::fromJson(const nlohmann::json& obj) {
    NativeGameCharacter out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "speed") {
            if (val.is_number()) {
                out.speed = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "jumpSpeed") {
            if (val.is_number()) {
                out.jumpSpeed = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "maxSlopeDegrees") {
            if (val.is_number()) {
                out.maxSlopeDegrees = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "stepHeight") {
            if (val.is_number()) {
                out.stepHeight = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameCharacter::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["speed"] = nlohmann::json(speed);
    }
    if (!omittedFields_.test(1)) {
        obj["jumpSpeed"] = nlohmann::json(jumpSpeed);
    }
    if (!omittedFields_.test(2)) {
        obj["maxSlopeDegrees"] = nlohmann::json(maxSlopeDegrees);
    }
    if (!omittedFields_.test(3)) {
        obj["stepHeight"] = nlohmann::json(stepHeight);
    }
    return obj;
}

NativeGameGameplay NativeGameGameplay::fromJson(const nlohmann::json& obj) {
    NativeGameGameplay out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "health") {
            if (val.is_number()) {
                out.health = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scoreValue") {
            if (val.is_number()) {
                out.scoreValue = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "collectible") {
            if (val.is_boolean()) {
                out.collectible = val.get<bool>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "lifetimeTicks") {
            if (val.is_number()) {
                out.lifetimeTicks = detail::toInt64(val);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameGameplay::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["health"] = nlohmann::json(health);
    }
    if (!omittedFields_.test(1)) {
        obj["scoreValue"] = nlohmann::json(scoreValue);
    }
    if (!omittedFields_.test(2)) {
        obj["collectible"] = nlohmann::json(collectible);
    }
    if (lifetimeTicks.has_value()) {
        obj["lifetimeTicks"] = nlohmann::json(*lifetimeTicks);
    }
    return obj;
}

NativeGameMaterial3D NativeGameMaterial3D::fromJson(const nlohmann::json& obj) {
    NativeGameMaterial3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "metalness") {
            if (val.is_number()) {
                out.metalness = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "roughness") {
            if (val.is_number()) {
                out.roughness = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "emissive") {
            if (val.is_string()) {
                out.emissive = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "alphaMode") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameMaterial3DAlphaMode(val.get_ref<const std::string&>())) {
                    out.alphaMode = *parsed;
                    out.omittedFields_.reset(4);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "alphaCutoff") {
            if (val.is_number()) {
                out.alphaCutoff = val.get<double>();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameMaterial3D::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["color"] = nlohmann::json(color);
    }
    if (!omittedFields_.test(1)) {
        obj["metalness"] = nlohmann::json(metalness);
    }
    if (!omittedFields_.test(2)) {
        obj["roughness"] = nlohmann::json(roughness);
    }
    if (!omittedFields_.test(3)) {
        obj["opacity"] = nlohmann::json(opacity);
    }
    if (emissive.has_value()) {
        obj["emissive"] = nlohmann::json(*emissive);
    }
    if (!omittedFields_.test(4)) {
        obj["alphaMode"] = nlohmann::json(std::string(toJsonString(alphaMode)));
    }
    if (!omittedFields_.test(5)) {
        obj["alphaCutoff"] = nlohmann::json(alphaCutoff);
    }
    return obj;
}

NativeGameVisualPrimitive NativeGameVisualPrimitive::fromJson(const nlohmann::json& obj) {
    NativeGameVisualPrimitive out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "shape") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameVisualPrimitiveShape(val.get_ref<const std::string&>())) {
                    out.shape = *parsed;
                    out.omittedFields_.reset(1);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "color") {
            if ((val.is_array() && val.size() == 4)) {
                out.color = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "size") {
            if ((val.is_array() && val.size() == 3)) {
                out.size = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "material") {
            if (val.is_object()) {
                out.material = NativeGameMaterial3D::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "castShadow") {
            if (val.is_boolean()) {
                out.castShadow = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "receiveShadow") {
            if (val.is_boolean()) {
                out.receiveShadow = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameVisualPrimitive::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["shape"] = nlohmann::json(std::string(toJsonString(shape)));
    }
    if (!omittedFields_.test(2)) {
        obj["color"] = [&]() { const auto& tup = (color); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    if (!omittedFields_.test(3)) {
        obj["size"] = [&]() { const auto& tup = (size); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (material.has_value()) {
        obj["material"] = (*material).toJson();
    }
    if (castShadow.has_value()) {
        obj["castShadow"] = nlohmann::json(*castShadow);
    }
    if (receiveShadow.has_value()) {
        obj["receiveShadow"] = nlohmann::json(*receiveShadow);
    }
    return obj;
}

NativeGameVisualModel NativeGameVisualModel::fromJson(const nlohmann::json& obj) {
    NativeGameVisualModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "cameraRelative") {
            if (val.is_boolean()) {
                out.cameraRelative = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "castShadow") {
            if (val.is_boolean()) {
                out.castShadow = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "receiveShadow") {
            if (val.is_boolean()) {
                out.receiveShadow = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameVisualModel::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["assetId"] = nlohmann::json(assetId);
    }
    if (cameraRelative.has_value()) {
        obj["cameraRelative"] = nlohmann::json(*cameraRelative);
    }
    if (castShadow.has_value()) {
        obj["castShadow"] = nlohmann::json(*castShadow);
    }
    if (receiveShadow.has_value()) {
        obj["receiveShadow"] = nlohmann::json(*receiveShadow);
    }
    return obj;
}

NativeGameVisual fromJson_NativeGameVisual(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "primitive") {
                return NativeGameVisualPrimitive::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "model") {
                return NativeGameVisualModel::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeGameVisual(const NativeGameVisual& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameVisualPrimitive>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameVisualModel>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameCamera3DProjection NativeGameCamera3DProjection::fromJson(const nlohmann::json& obj) {
    NativeGameCamera3DProjection out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "fov") {
            if (val.is_number()) {
                out.fov = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "near") {
            if (val.is_number()) {
                out.near = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "far") {
            if (val.is_number()) {
                out.far = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameCamera3DProjection::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["fov"] = nlohmann::json(fov);
    }
    if (!omittedFields_.test(2)) {
        obj["near"] = nlohmann::json(near);
    }
    if (!omittedFields_.test(3)) {
        obj["far"] = nlohmann::json(far);
    }
    return obj;
}

NativeGameCamera3DBehavior NativeGameCamera3DBehavior::fromJson(const nlohmann::json& obj) {
    NativeGameCamera3DBehavior out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameCamera3DBehavior::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    return obj;
}

NativeGameCamera3D NativeGameCamera3D::fromJson(const nlohmann::json& obj) {
    NativeGameCamera3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "projection") {
            if (val.is_object()) {
                out.projection = NativeGameCamera3DProjection::fromJson(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "behavior") {
            if (val.is_object()) {
                out.behavior = NativeGameCamera3DBehavior::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameCamera3D::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["projection"] = (projection).toJson();
    }
    if (!omittedFields_.test(1)) {
        obj["behavior"] = (behavior).toJson();
    }
    return obj;
}

NativeGameAnimator3D NativeGameAnimator3D::fromJson(const nlohmann::json& obj) {
    NativeGameAnimator3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "clips") {
            if (val.is_object()) {
                out.clips = [&]() { std::map<std::string, std::string> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv.get<std::string>()); } return m; }();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "initialClip") {
            if (val.is_string()) {
                out.initialClip = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "playbackRate") {
            if (val.is_number()) {
                out.playbackRate = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameAnimator3D::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["clips"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (clips)) { o[mk] = nlohmann::json(mv); } return o; }();
    }
    if (!omittedFields_.test(1)) {
        obj["initialClip"] = nlohmann::json(initialClip);
    }
    if (!omittedFields_.test(2)) {
        obj["playbackRate"] = nlohmann::json(playbackRate);
    }
    if (!omittedFields_.test(3)) {
        obj["loop"] = nlohmann::json(loop);
    }
    return obj;
}

NativeGameLight3DDirectional NativeGameLight3DDirectional::fromJson(const nlohmann::json& obj) {
    NativeGameLight3DDirectional out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "castShadow") {
            if (val.is_boolean()) {
                out.castShadow = val.get<bool>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "shadowBias") {
            if (val.is_number()) {
                out.shadowBias = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "shadowNormalBias") {
            if (val.is_number()) {
                out.shadowNormalBias = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameLight3DDirectional::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["color"] = nlohmann::json(color);
    }
    if (!omittedFields_.test(2)) {
        obj["intensity"] = nlohmann::json(intensity);
    }
    if (!omittedFields_.test(3)) {
        obj["castShadow"] = nlohmann::json(castShadow);
    }
    if (shadowBias.has_value()) {
        obj["shadowBias"] = nlohmann::json(*shadowBias);
    }
    if (shadowNormalBias.has_value()) {
        obj["shadowNormalBias"] = nlohmann::json(*shadowNormalBias);
    }
    return obj;
}

NativeGameLight3DPoint NativeGameLight3DPoint::fromJson(const nlohmann::json& obj) {
    NativeGameLight3DPoint out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "range") {
            if (val.is_number()) {
                out.range = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "decay") {
            if (val.is_number()) {
                out.decay = val.get<double>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "castShadow") {
            if (val.is_boolean()) {
                out.castShadow = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "shadowBias") {
            if (val.is_number()) {
                out.shadowBias = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "shadowNormalBias") {
            if (val.is_number()) {
                out.shadowNormalBias = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameLight3DPoint::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["color"] = nlohmann::json(color);
    }
    if (!omittedFields_.test(2)) {
        obj["intensity"] = nlohmann::json(intensity);
    }
    if (!omittedFields_.test(3)) {
        obj["range"] = nlohmann::json(range);
    }
    if (!omittedFields_.test(4)) {
        obj["decay"] = nlohmann::json(decay);
    }
    if (castShadow.has_value()) {
        obj["castShadow"] = nlohmann::json(*castShadow);
    }
    if (shadowBias.has_value()) {
        obj["shadowBias"] = nlohmann::json(*shadowBias);
    }
    if (shadowNormalBias.has_value()) {
        obj["shadowNormalBias"] = nlohmann::json(*shadowNormalBias);
    }
    return obj;
}

NativeGameLight3D fromJson_NativeGameLight3D(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "directional") {
                return NativeGameLight3DDirectional::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "point") {
                return NativeGameLight3DPoint::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeGameLight3D(const NativeGameLight3D& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameLight3DDirectional>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameLight3DPoint>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameDecal3DSize NativeGameDecal3DSize::fromJson(const nlohmann::json& obj) {
    NativeGameDecal3DSize out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "z") {
            if (val.is_number()) {
                out.z = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameDecal3DSize::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(1)) {
        obj["y"] = nlohmann::json(y);
    }
    if (!omittedFields_.test(2)) {
        obj["z"] = nlohmann::json(z);
    }
    return obj;
}

NativeGameDecal3D NativeGameDecal3D::fromJson(const nlohmann::json& obj) {
    NativeGameDecal3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "receiverId") {
            if (val.is_string()) {
                out.receiverId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "size") {
            if (val.is_object()) {
                out.size = NativeGameDecal3DSize::fromJson(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "renderOrder") {
            if (val.is_number()) {
                out.renderOrder = detail::toInt64(val);
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameDecal3D::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["assetId"] = nlohmann::json(assetId);
    }
    if (!omittedFields_.test(1)) {
        obj["receiverId"] = nlohmann::json(receiverId);
    }
    if (!omittedFields_.test(2)) {
        obj["size"] = (size).toJson();
    }
    if (!omittedFields_.test(3)) {
        obj["opacity"] = nlohmann::json(opacity);
    }
    if (!omittedFields_.test(4)) {
        obj["renderOrder"] = nlohmann::json(renderOrder);
    }
    return obj;
}

NativeGameParticleEmitterBurstsItem NativeGameParticleEmitterBurstsItem::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterBurstsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "time") {
            if (val.is_number()) {
                out.time = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "cycles") {
            if (val.is_number()) {
                out.cycles = detail::toInt64(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "interval") {
            if (val.is_number()) {
                out.interval = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterBurstsItem::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["time"] = nlohmann::json(time);
    }
    if (!omittedFields_.test(1)) {
        obj["count"] = nlohmann::json(count);
    }
    if (!omittedFields_.test(2)) {
        obj["cycles"] = nlohmann::json(cycles);
    }
    if (!omittedFields_.test(3)) {
        obj["interval"] = nlohmann::json(interval);
    }
    return obj;
}

NativeGameParticleEmitterShapePoint NativeGameParticleEmitterShapePoint::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterShapePoint out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterShapePoint::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    return obj;
}

NativeGameParticleEmitterShapeSphere NativeGameParticleEmitterShapeSphere::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterShapeSphere out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "fromSurface") {
            if (val.is_boolean()) {
                out.fromSurface = val.get<bool>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterShapeSphere::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["radius"] = nlohmann::json(radius);
    }
    if (!omittedFields_.test(2)) {
        obj["fromSurface"] = nlohmann::json(fromSurface);
    }
    return obj;
}

NativeGameParticleEmitterShapeCone NativeGameParticleEmitterShapeCone::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterShapeCone out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "angle") {
            if (val.is_number()) {
                out.angle = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterShapeCone::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["angle"] = nlohmann::json(angle);
    }
    if (!omittedFields_.test(2)) {
        obj["radius"] = nlohmann::json(radius);
    }
    return obj;
}

NativeGameParticleEmitterShapeBoxSize NativeGameParticleEmitterShapeBoxSize::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterShapeBoxSize out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "z") {
            if (val.is_number()) {
                out.z = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterShapeBoxSize::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(1)) {
        obj["y"] = nlohmann::json(y);
    }
    if (!omittedFields_.test(2)) {
        obj["z"] = nlohmann::json(z);
    }
    return obj;
}

NativeGameParticleEmitterShapeBox NativeGameParticleEmitterShapeBox::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterShapeBox out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "size") {
            if (val.is_object()) {
                out.size = NativeGameParticleEmitterShapeBoxSize::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterShapeBox::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["size"] = (size).toJson();
    }
    return obj;
}

NativeGameParticleEmitterShape fromJson_NativeGameParticleEmitterShape(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "point") {
                return NativeGameParticleEmitterShapePoint::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "sphere") {
                return NativeGameParticleEmitterShapeSphere::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "cone") {
                return NativeGameParticleEmitterShapeCone::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "box") {
                return NativeGameParticleEmitterShapeBox::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeGameParticleEmitterShape(const NativeGameParticleEmitterShape& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameParticleEmitterShapePoint>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterShapeSphere>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterShapeCone>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterShapeBox>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameParticleEmitterLifetimeOption1 NativeGameParticleEmitterLifetimeOption1::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterLifetimeOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "min") {
            if (val.is_number()) {
                out.min = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterLifetimeOption1::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["min"] = nlohmann::json(min);
    }
    if (!omittedFields_.test(1)) {
        obj["max"] = nlohmann::json(max);
    }
    return obj;
}

NativeGameParticleEmitterLifetime fromJson_NativeGameParticleEmitterLifetime(const nlohmann::json& val) {
    if (val.is_number()) { return val.get<double>(); }
    if (val.is_object()) { return NativeGameParticleEmitterLifetimeOption1::fromJson(val); }
    return val;
}

nlohmann::json toJson_NativeGameParticleEmitterLifetime(const NativeGameParticleEmitterLifetime& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterLifetimeOption1>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameParticleEmitterSpeedOption1 NativeGameParticleEmitterSpeedOption1::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterSpeedOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "min") {
            if (val.is_number()) {
                out.min = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterSpeedOption1::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["min"] = nlohmann::json(min);
    }
    if (!omittedFields_.test(1)) {
        obj["max"] = nlohmann::json(max);
    }
    return obj;
}

NativeGameParticleEmitterSpeed fromJson_NativeGameParticleEmitterSpeed(const nlohmann::json& val) {
    if (val.is_number()) { return val.get<double>(); }
    if (val.is_object()) { return NativeGameParticleEmitterSpeedOption1::fromJson(val); }
    return val;
}

nlohmann::json toJson_NativeGameParticleEmitterSpeed(const NativeGameParticleEmitterSpeed& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterSpeedOption1>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameParticleEmitterSizeOption1 NativeGameParticleEmitterSizeOption1::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterSizeOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "min") {
            if (val.is_number()) {
                out.min = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterSizeOption1::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["min"] = nlohmann::json(min);
    }
    if (!omittedFields_.test(1)) {
        obj["max"] = nlohmann::json(max);
    }
    return obj;
}

NativeGameParticleEmitterSize fromJson_NativeGameParticleEmitterSize(const nlohmann::json& val) {
    if (val.is_number()) { return val.get<double>(); }
    if (val.is_object()) { return NativeGameParticleEmitterSizeOption1::fromJson(val); }
    return val;
}

nlohmann::json toJson_NativeGameParticleEmitterSize(const NativeGameParticleEmitterSize& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterSizeOption1>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameParticleEmitterRotationOption1 NativeGameParticleEmitterRotationOption1::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterRotationOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "min") {
            if (val.is_number()) {
                out.min = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterRotationOption1::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["min"] = nlohmann::json(min);
    }
    if (!omittedFields_.test(1)) {
        obj["max"] = nlohmann::json(max);
    }
    return obj;
}

NativeGameParticleEmitterRotation fromJson_NativeGameParticleEmitterRotation(const nlohmann::json& val) {
    if (val.is_number()) { return val.get<double>(); }
    if (val.is_object()) { return NativeGameParticleEmitterRotationOption1::fromJson(val); }
    return val;
}

nlohmann::json toJson_NativeGameParticleEmitterRotation(const NativeGameParticleEmitterRotation& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, double>) {
            return nlohmann::json(item);
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleEmitterRotationOption1>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameParticleEmitterSizeOverLifetimeItem NativeGameParticleEmitterSizeOverLifetimeItem::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterSizeOverLifetimeItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "t") {
            if (val.is_number()) {
                out.t = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "value") {
            if (val.is_number()) {
                out.value = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterSizeOverLifetimeItem::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["t"] = nlohmann::json(t);
    }
    if (!omittedFields_.test(1)) {
        obj["value"] = nlohmann::json(value);
    }
    return obj;
}

NativeGameParticleEmitterOpacityOverLifetimeItem NativeGameParticleEmitterOpacityOverLifetimeItem::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterOpacityOverLifetimeItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "t") {
            if (val.is_number()) {
                out.t = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "value") {
            if (val.is_number()) {
                out.value = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterOpacityOverLifetimeItem::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["t"] = nlohmann::json(t);
    }
    if (!omittedFields_.test(1)) {
        obj["value"] = nlohmann::json(value);
    }
    return obj;
}

NativeGameParticleEmitterColorOverLifetimeItem NativeGameParticleEmitterColorOverLifetimeItem::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterColorOverLifetimeItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "t") {
            if (val.is_number()) {
                out.t = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterColorOverLifetimeItem::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["t"] = nlohmann::json(t);
    }
    if (!omittedFields_.test(1)) {
        obj["color"] = nlohmann::json(color);
    }
    return obj;
}

NativeGameParticleEmitterGravity NativeGameParticleEmitterGravity::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitterGravity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "z") {
            if (val.is_number()) {
                out.z = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitterGravity::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(1)) {
        obj["y"] = nlohmann::json(y);
    }
    if (!omittedFields_.test(2)) {
        obj["z"] = nlohmann::json(z);
    }
    return obj;
}

NativeGameParticleRenderBillboard NativeGameParticleRenderBillboard::fromJson(const nlohmann::json& obj) {
    NativeGameParticleRenderBillboard out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleRenderBillboard::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    return obj;
}

NativeGameParticleRenderStretched NativeGameParticleRenderStretched::fromJson(const nlohmann::json& obj) {
    NativeGameParticleRenderStretched out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "length") {
            if (val.is_number()) {
                out.length = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "speedScale") {
            if (val.is_number()) {
                out.speedScale = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleRenderStretched::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["length"] = nlohmann::json(length);
    }
    if (!omittedFields_.test(2)) {
        obj["speedScale"] = nlohmann::json(speedScale);
    }
    return obj;
}

NativeGameParticleRenderMesh NativeGameParticleRenderMesh::fromJson(const nlohmann::json& obj) {
    NativeGameParticleRenderMesh out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "shape") {
            if (val.is_string()) {
                out.shape = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "align") {
            if (val.is_string()) {
                out.align = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleRenderMesh::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["shape"] = nlohmann::json(shape);
    }
    if (!omittedFields_.test(2)) {
        obj["align"] = nlohmann::json(align);
    }
    return obj;
}

NativeGameParticleRender fromJson_NativeGameParticleRender(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "billboard") {
                return NativeGameParticleRenderBillboard::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "stretched") {
                return NativeGameParticleRenderStretched::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "mesh") {
                return NativeGameParticleRenderMesh::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeGameParticleRender(const NativeGameParticleRender& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameParticleRenderBillboard>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleRenderStretched>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameParticleRenderMesh>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameParticleEmitter NativeGameParticleEmitter::fromJson(const nlohmann::json& obj) {
    NativeGameParticleEmitter out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "playOnStart") {
            if (val.is_boolean()) {
                out.playOnStart = val.get<bool>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "duration") {
            if (val.is_number()) {
                out.duration = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "rate") {
            if (val.is_number()) {
                out.rate = val.get<double>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "bursts") {
            if (val.is_array()) {
                out.bursts = [&]() { std::vector<NativeGameParticleEmitterBurstsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameParticleEmitterBurstsItem::fromJson(el)); } return v; }();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "maxParticles") {
            if (val.is_number()) {
                out.maxParticles = detail::toInt64(val);
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "shape") {
            out.shape = fromJson_NativeGameParticleEmitterShape(val);
            out.omittedFields_.reset(7);
        }
        else if (key == "space") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameParticleEmitterSpace(val.get_ref<const std::string&>())) {
                    out.space = *parsed;
                    out.omittedFields_.reset(8);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "lifetime") {
            out.lifetime = fromJson_NativeGameParticleEmitterLifetime(val);
            out.omittedFields_.reset(9);
        }
        else if (key == "speed") {
            out.speed = fromJson_NativeGameParticleEmitterSpeed(val);
            out.omittedFields_.reset(10);
        }
        else if (key == "size") {
            out.size = fromJson_NativeGameParticleEmitterSize(val);
            out.omittedFields_.reset(11);
        }
        else if (key == "rotation") {
            out.rotation = fromJson_NativeGameParticleEmitterRotation(val);
            out.omittedFields_.reset(12);
        }
        else if (key == "angularVelocity") {
            out.angularVelocity = fromJson_NativeGameParticleEmitterRotation(val);
            out.omittedFields_.reset(13);
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(14);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
                out.omittedFields_.reset(15);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sizeOverLifetime") {
            if (val.is_array()) {
                out.sizeOverLifetime = [&]() { std::vector<NativeGameParticleEmitterSizeOverLifetimeItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameParticleEmitterSizeOverLifetimeItem::fromJson(el)); } return v; }();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "opacityOverLifetime") {
            if (val.is_array()) {
                out.opacityOverLifetime = [&]() { std::vector<NativeGameParticleEmitterOpacityOverLifetimeItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameParticleEmitterOpacityOverLifetimeItem::fromJson(el)); } return v; }();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "colorOverLifetime") {
            if (val.is_array()) {
                out.colorOverLifetime = [&]() { std::vector<NativeGameParticleEmitterColorOverLifetimeItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameParticleEmitterColorOverLifetimeItem::fromJson(el)); } return v; }();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "gravity") {
            if (val.is_object()) {
                out.gravity = NativeGameParticleEmitterGravity::fromJson(val);
                out.omittedFields_.reset(16);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "drag") {
            if (val.is_number()) {
                out.drag = val.get<double>();
                out.omittedFields_.reset(17);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "blend") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameParticleEmitterBlend(val.get_ref<const std::string&>())) {
                    out.blend = *parsed;
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "unlit") {
            if (val.is_boolean()) {
                out.unlit = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "render") {
            out.render = fromJson_NativeGameParticleRender(val);
        }
        else if (key == "softness") {
            if (val.is_number()) {
                out.softness = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleEmitter::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["playOnStart"] = nlohmann::json(playOnStart);
    }
    if (!omittedFields_.test(2)) {
        obj["duration"] = nlohmann::json(duration);
    }
    if (!omittedFields_.test(3)) {
        obj["loop"] = nlohmann::json(loop);
    }
    if (!omittedFields_.test(4)) {
        obj["rate"] = nlohmann::json(rate);
    }
    if (!omittedFields_.test(5)) {
        obj["bursts"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (bursts)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(6)) {
        obj["maxParticles"] = nlohmann::json(maxParticles);
    }
    if (!omittedFields_.test(7)) {
        obj["shape"] = toJson_NativeGameParticleEmitterShape(shape);
    }
    if (!omittedFields_.test(8)) {
        obj["space"] = nlohmann::json(std::string(toJsonString(space)));
    }
    if (!omittedFields_.test(9)) {
        obj["lifetime"] = toJson_NativeGameParticleEmitterLifetime(lifetime);
    }
    if (!omittedFields_.test(10)) {
        obj["speed"] = toJson_NativeGameParticleEmitterSpeed(speed);
    }
    if (!omittedFields_.test(11)) {
        obj["size"] = toJson_NativeGameParticleEmitterSize(size);
    }
    if (!omittedFields_.test(12)) {
        obj["rotation"] = toJson_NativeGameParticleEmitterRotation(rotation);
    }
    if (!omittedFields_.test(13)) {
        obj["angularVelocity"] = toJson_NativeGameParticleEmitterRotation(angularVelocity);
    }
    if (!omittedFields_.test(14)) {
        obj["color"] = nlohmann::json(color);
    }
    if (!omittedFields_.test(15)) {
        obj["opacity"] = nlohmann::json(opacity);
    }
    if (sizeOverLifetime.has_value()) {
        obj["sizeOverLifetime"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*sizeOverLifetime)) { a.push_back((el).toJson()); } return a; }();
    }
    if (opacityOverLifetime.has_value()) {
        obj["opacityOverLifetime"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*opacityOverLifetime)) { a.push_back((el).toJson()); } return a; }();
    }
    if (colorOverLifetime.has_value()) {
        obj["colorOverLifetime"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*colorOverLifetime)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(16)) {
        obj["gravity"] = (gravity).toJson();
    }
    if (!omittedFields_.test(17)) {
        obj["drag"] = nlohmann::json(drag);
    }
    if (blend.has_value()) {
        obj["blend"] = nlohmann::json(std::string(toJsonString(*blend)));
    }
    if (unlit.has_value()) {
        obj["unlit"] = nlohmann::json(*unlit);
    }
    if (render.has_value()) {
        obj["render"] = toJson_NativeGameParticleRender(*render);
    }
    if (softness.has_value()) {
        obj["softness"] = nlohmann::json(*softness);
    }
    return obj;
}

NativeGameParticles NativeGameParticles::fromJson(const nlohmann::json& obj) {
    NativeGameParticles out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "emitters") {
            if (val.is_array()) {
                out.emitters = [&]() { std::vector<NativeGameParticleEmitter> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameParticleEmitter::fromJson(el)); } return v; }();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticles::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["emitters"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (emitters)) { a.push_back((el).toJson()); } return a; }();
    }
    return obj;
}

NativeGameEntity NativeGameEntity::fromJson(const nlohmann::json& obj) {
    NativeGameEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "parentId") {
            if (val.is_string()) {
                out.parentId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "prefabId") {
            if (val.is_string()) {
                out.prefabId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "prefabOverrides") {
            if (val.is_array()) {
                out.prefabOverrides = [&]() { std::vector<NativeGamePrefabOverride> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGamePrefabOverride::fromJson(el)); } return v; }();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "body") {
            if (val.is_object()) {
                out.body = NativeGameBody::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "collider") {
            out.collider = fromJson_NativeGameCollider(val);
        }
        else if (key == "character") {
            if (val.is_object()) {
                out.character = NativeGameCharacter::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "gameplay") {
            if (val.is_object()) {
                out.gameplay = NativeGameGameplay::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "visual") {
            out.visual = fromJson_NativeGameVisual(val);
        }
        else if (key == "camera3d") {
            if (val.is_object()) {
                out.camera3d = NativeGameCamera3D::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "animator3d") {
            if (val.is_object()) {
                out.animator3d = NativeGameAnimator3D::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "light3d") {
            out.light3d = fromJson_NativeGameLight3D(val);
        }
        else if (key == "decal3d") {
            if (val.is_object()) {
                out.decal3d = NativeGameDecal3D::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "particles") {
            if (val.is_object()) {
                out.particles = NativeGameParticles::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "transform") {
            if (val.is_object()) {
                out.transform = NativeGameTransform::fromJson(val);
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, nlohmann::json> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv); } return m; }();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assetIds") {
            if (val.is_array()) {
                out.assetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "behaviors") {
            if (val.is_array()) {
                out.behaviors = [&]() { std::vector<NativeGameBehavior> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameBehavior::fromJson(el)); } return v; }();
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEntity::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["name"] = nlohmann::json(name);
    }
    if (parentId.has_value()) {
        obj["parentId"] = nlohmann::json(*parentId);
    }
    if (prefabId.has_value()) {
        obj["prefabId"] = nlohmann::json(*prefabId);
    }
    if (!omittedFields_.test(2)) {
        obj["prefabOverrides"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (prefabOverrides)) { a.push_back((el).toJson()); } return a; }();
    }
    if (body.has_value()) {
        obj["body"] = (*body).toJson();
    }
    if (collider.has_value()) {
        obj["collider"] = toJson_NativeGameCollider(*collider);
    }
    if (character.has_value()) {
        obj["character"] = (*character).toJson();
    }
    if (gameplay.has_value()) {
        obj["gameplay"] = (*gameplay).toJson();
    }
    if (visual.has_value()) {
        obj["visual"] = toJson_NativeGameVisual(*visual);
    }
    if (camera3d.has_value()) {
        obj["camera3d"] = (*camera3d).toJson();
    }
    if (animator3d.has_value()) {
        obj["animator3d"] = (*animator3d).toJson();
    }
    if (light3d.has_value()) {
        obj["light3d"] = toJson_NativeGameLight3D(*light3d);
    }
    if (decal3d.has_value()) {
        obj["decal3d"] = (*decal3d).toJson();
    }
    if (particles.has_value()) {
        obj["particles"] = (*particles).toJson();
    }
    if (!omittedFields_.test(3)) {
        obj["transform"] = (transform).toJson();
    }
    if (!omittedFields_.test(4)) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (props)) { o[mk] = mv; } return o; }();
    }
    if (!omittedFields_.test(5)) {
        obj["assetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (assetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!omittedFields_.test(6)) {
        obj["behaviors"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (behaviors)) { a.push_back((el).toJson()); } return a; }();
    }
    return obj;
}

NativeGameScene NativeGameScene::fromJson(const nlohmann::json& obj) {
    NativeGameScene out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "environment") {
            if (val.is_object()) {
                out.environment = NativeGameEnvironment3D::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "activeCameraId") {
            if (val.is_string()) {
                out.activeCameraId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entities") {
            if (val.is_array()) {
                out.entities = [&]() { std::vector<NativeGameEntity> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameEntity::fromJson(el)); } return v; }();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScene::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["name"] = nlohmann::json(name);
    }
    if (environment.has_value()) {
        obj["environment"] = (*environment).toJson();
    }
    if (activeCameraId.has_value()) {
        obj["activeCameraId"] = nlohmann::json(*activeCameraId);
    }
    if (!omittedFields_.test(2)) {
        obj["entities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (entities)) { a.push_back((el).toJson()); } return a; }();
    }
    return obj;
}

NativeGamePrefab NativeGamePrefab::fromJson(const nlohmann::json& obj) {
    NativeGamePrefab out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entities") {
            if (val.is_array()) {
                out.entities = [&]() { std::vector<NativeGameEntity> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameEntity::fromJson(el)); } return v; }();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGamePrefab::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["name"] = nlohmann::json(name);
    }
    if (!omittedFields_.test(2)) {
        obj["entities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (entities)) { a.push_back((el).toJson()); } return a; }();
    }
    return obj;
}

NativeGameScript NativeGameScript::fromJson(const nlohmann::json& obj) {
    NativeGameScript out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "source") {
            if (val.is_string()) {
                out.source = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "stateVersion") {
            if (val.is_number()) {
                out.stateVersion = detail::toInt64(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScript::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["source"] = nlohmann::json(source);
    }
    if (!omittedFields_.test(2)) {
        obj["stateVersion"] = nlohmann::json(stateVersion);
    }
    return obj;
}

NativeGameAssetImportSettings NativeGameAssetImportSettings::fromJson(const nlohmann::json& obj) {
    NativeGameAssetImportSettings out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "maxVertices") {
            if (val.is_number()) {
                out.maxVertices = detail::toInt64(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "maxIndices") {
            if (val.is_number()) {
                out.maxIndices = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "maxNodes") {
            if (val.is_number()) {
                out.maxNodes = detail::toInt64(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameAssetImportSettings::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["maxVertices"] = nlohmann::json(maxVertices);
    }
    if (!omittedFields_.test(1)) {
        obj["maxIndices"] = nlohmann::json(maxIndices);
    }
    if (!omittedFields_.test(2)) {
        obj["maxNodes"] = nlohmann::json(maxNodes);
    }
    return obj;
}

NativeGameAsset NativeGameAsset::fromJson(const nlohmann::json& obj) {
    NativeGameAsset out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameAssetKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(1);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "digest") {
            if (val.is_string()) {
                out.digest = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "path") {
            if (val.is_string()) {
                out.path = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "size") {
            if (val.is_number()) {
                out.size = detail::toInt64(val);
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "dependencies") {
            if (val.is_array()) {
                out.dependencies = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "importSettings") {
            if (val.is_object()) {
                out.importSettings = NativeGameAssetImportSettings::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameAsset::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(kind)));
    }
    if (!omittedFields_.test(2)) {
        obj["digest"] = nlohmann::json(digest);
    }
    if (!omittedFields_.test(3)) {
        obj["path"] = nlohmann::json(path);
    }
    if (!omittedFields_.test(4)) {
        obj["size"] = nlohmann::json(size);
    }
    if (!omittedFields_.test(5)) {
        obj["dependencies"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (dependencies)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (importSettings.has_value()) {
        obj["importSettings"] = (*importSettings).toJson();
    }
    return obj;
}

NativeGameInputAction NativeGameInputAction::fromJson(const nlohmann::json& obj) {
    NativeGameInputAction out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "bindings") {
            if (val.is_array()) {
                out.bindings = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameInputAction::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["bindings"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (bindings)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

NativeGameFixedCamera NativeGameFixedCamera::fromJson(const nlohmann::json& obj) {
    NativeGameFixedCamera out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "position") {
            if ((val.is_array() && val.size() == 3)) {
                out.position = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "target") {
            if ((val.is_array() && val.size() == 3)) {
                out.target = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "fov") {
            if (val.is_number()) {
                out.fov = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "up") {
            if ((val.is_array() && val.size() == 3)) {
                out.up = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "near") {
            if (val.is_number()) {
                out.near = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "far") {
            if (val.is_number()) {
                out.far = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameFixedCamera::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["position"] = [&]() { const auto& tup = (position); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!omittedFields_.test(1)) {
        obj["target"] = [&]() { const auto& tup = (target); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!omittedFields_.test(2)) {
        obj["fov"] = nlohmann::json(fov);
    }
    if (up.has_value()) {
        obj["up"] = [&]() { const auto& tup = (*up); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (near.has_value()) {
        obj["near"] = nlohmann::json(*near);
    }
    if (far.has_value()) {
        obj["far"] = nlohmann::json(*far);
    }
    return obj;
}

NativeGameFirstPersonCamera NativeGameFirstPersonCamera::fromJson(const nlohmann::json& obj) {
    NativeGameFirstPersonCamera out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "targetId") {
            if (val.is_string()) {
                out.targetId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "offset") {
            if ((val.is_array() && val.size() == 3)) {
                out.offset = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "yaw") {
            if (val.is_number()) {
                out.yaw = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "pitch") {
            if (val.is_number()) {
                out.pitch = val.get<double>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sensitivity") {
            if (val.is_number()) {
                out.sensitivity = val.get<double>();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "minPitch") {
            if (val.is_number()) {
                out.minPitch = val.get<double>();
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "maxPitch") {
            if (val.is_number()) {
                out.maxPitch = val.get<double>();
                out.omittedFields_.reset(7);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "fov") {
            if (val.is_number()) {
                out.fov = val.get<double>();
                out.omittedFields_.reset(8);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "near") {
            if (val.is_number()) {
                out.near = val.get<double>();
                out.omittedFields_.reset(9);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "far") {
            if (val.is_number()) {
                out.far = val.get<double>();
                out.omittedFields_.reset(10);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameFirstPersonCamera::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["targetId"] = nlohmann::json(targetId);
    }
    if (!omittedFields_.test(2)) {
        obj["offset"] = [&]() { const auto& tup = (offset); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!omittedFields_.test(3)) {
        obj["yaw"] = nlohmann::json(yaw);
    }
    if (!omittedFields_.test(4)) {
        obj["pitch"] = nlohmann::json(pitch);
    }
    if (!omittedFields_.test(5)) {
        obj["sensitivity"] = nlohmann::json(sensitivity);
    }
    if (!omittedFields_.test(6)) {
        obj["minPitch"] = nlohmann::json(minPitch);
    }
    if (!omittedFields_.test(7)) {
        obj["maxPitch"] = nlohmann::json(maxPitch);
    }
    if (!omittedFields_.test(8)) {
        obj["fov"] = nlohmann::json(fov);
    }
    if (!omittedFields_.test(9)) {
        obj["near"] = nlohmann::json(near);
    }
    if (!omittedFields_.test(10)) {
        obj["far"] = nlohmann::json(far);
    }
    return obj;
}

NativeGameCamera fromJson_NativeGameCamera(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "firstPerson")) {
            return NativeGameFirstPersonCamera::fromJson(val);
        }
    }
    if (val.is_object()) { return NativeGameFixedCamera::fromJson(val); }
    return val;
}

nlohmann::json toJson_NativeGameCamera(const NativeGameCamera& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameFixedCamera>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameFirstPersonCamera>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGamePresentation NativeGamePresentation::fromJson(const nlohmann::json& obj) {
    NativeGamePresentation out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "aspectRatio") {
            if (val.is_number()) {
                out.aspectRatio = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "hudWidth") {
            if (val.is_number()) {
                out.hudWidth = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "hudHeight") {
            if (val.is_number()) {
                out.hudHeight = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGamePresentation::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["aspectRatio"] = nlohmann::json(aspectRatio);
    }
    if (!omittedFields_.test(1)) {
        obj["hudWidth"] = nlohmann::json(hudWidth);
    }
    if (!omittedFields_.test(2)) {
        obj["hudHeight"] = nlohmann::json(hudHeight);
    }
    return obj;
}

NativeGameUiTreeNodesItemPanelAnchor NativeGameUiTreeNodesItemPanelAnchor::fromJson(const nlohmann::json& obj) {
    NativeGameUiTreeNodesItemPanelAnchor out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameUiTreeNodesItemPanelAnchor::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(1)) {
        obj["y"] = nlohmann::json(y);
    }
    return obj;
}

NativeGameUiTreeNodesItemPanelOffset NativeGameUiTreeNodesItemPanelOffset::fromJson(const nlohmann::json& obj) {
    NativeGameUiTreeNodesItemPanelOffset out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameUiTreeNodesItemPanelOffset::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(1)) {
        obj["y"] = nlohmann::json(y);
    }
    return obj;
}

NativeGameUiTreeNodesItemPanel NativeGameUiTreeNodesItemPanel::fromJson(const nlohmann::json& obj) {
    NativeGameUiTreeNodesItemPanel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "parent") {
            if (val.is_string()) {
                out.parent = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "anchor") {
            if (val.is_object()) {
                out.anchor = NativeGameUiTreeNodesItemPanelAnchor::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "pivot") {
            if (val.is_object()) {
                out.pivot = NativeGameUiTreeNodesItemPanelAnchor::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "offset") {
            if (val.is_object()) {
                out.offset = NativeGameUiTreeNodesItemPanelOffset::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "visible") {
            if (val.is_boolean()) {
                out.visible = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "cornerRadius") {
            if (val.is_number()) {
                out.cornerRadius = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameUiTreeNodesItemPanel::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["id"] = nlohmann::json(id);
    }
    if (parent.has_value()) {
        obj["parent"] = nlohmann::json(*parent);
    }
    if (anchor.has_value()) {
        obj["anchor"] = (*anchor).toJson();
    }
    if (pivot.has_value()) {
        obj["pivot"] = (*pivot).toJson();
    }
    if (offset.has_value()) {
        obj["offset"] = (*offset).toJson();
    }
    if (width.has_value()) {
        obj["width"] = nlohmann::json(*width);
    }
    if (height.has_value()) {
        obj["height"] = nlohmann::json(*height);
    }
    if (visible.has_value()) {
        obj["visible"] = nlohmann::json(*visible);
    }
    if (opacity.has_value()) {
        obj["opacity"] = nlohmann::json(*opacity);
    }
    if (color.has_value()) {
        obj["color"] = nlohmann::json(*color);
    }
    if (cornerRadius.has_value()) {
        obj["cornerRadius"] = nlohmann::json(*cornerRadius);
    }
    return obj;
}

NativeGameUiTreeNodesItemText NativeGameUiTreeNodesItemText::fromJson(const nlohmann::json& obj) {
    NativeGameUiTreeNodesItemText out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "parent") {
            if (val.is_string()) {
                out.parent = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "anchor") {
            if (val.is_object()) {
                out.anchor = NativeGameUiTreeNodesItemPanelAnchor::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "pivot") {
            if (val.is_object()) {
                out.pivot = NativeGameUiTreeNodesItemPanelAnchor::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "offset") {
            if (val.is_object()) {
                out.offset = NativeGameUiTreeNodesItemPanelOffset::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "visible") {
            if (val.is_boolean()) {
                out.visible = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "size") {
            if (val.is_number()) {
                out.size = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "fontId") {
            if (val.is_string()) {
                out.fontId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "align") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameUiTreeNodesItemTextAlign(val.get_ref<const std::string&>())) {
                    out.align = *parsed;
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameUiTreeNodesItemText::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["id"] = nlohmann::json(id);
    }
    if (parent.has_value()) {
        obj["parent"] = nlohmann::json(*parent);
    }
    if (anchor.has_value()) {
        obj["anchor"] = (*anchor).toJson();
    }
    if (pivot.has_value()) {
        obj["pivot"] = (*pivot).toJson();
    }
    if (offset.has_value()) {
        obj["offset"] = (*offset).toJson();
    }
    if (width.has_value()) {
        obj["width"] = nlohmann::json(*width);
    }
    if (height.has_value()) {
        obj["height"] = nlohmann::json(*height);
    }
    if (visible.has_value()) {
        obj["visible"] = nlohmann::json(*visible);
    }
    if (opacity.has_value()) {
        obj["opacity"] = nlohmann::json(*opacity);
    }
    if (size.has_value()) {
        obj["size"] = nlohmann::json(*size);
    }
    if (color.has_value()) {
        obj["color"] = nlohmann::json(*color);
    }
    if (fontId.has_value()) {
        obj["fontId"] = nlohmann::json(*fontId);
    }
    if (!omittedFields_.test(2)) {
        obj["text"] = nlohmann::json(text);
    }
    if (align.has_value()) {
        obj["align"] = nlohmann::json(std::string(toJsonString(*align)));
    }
    return obj;
}

NativeGameUiTreeNodesItemBar NativeGameUiTreeNodesItemBar::fromJson(const nlohmann::json& obj) {
    NativeGameUiTreeNodesItemBar out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "parent") {
            if (val.is_string()) {
                out.parent = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "anchor") {
            if (val.is_object()) {
                out.anchor = NativeGameUiTreeNodesItemPanelAnchor::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "pivot") {
            if (val.is_object()) {
                out.pivot = NativeGameUiTreeNodesItemPanelAnchor::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "offset") {
            if (val.is_object()) {
                out.offset = NativeGameUiTreeNodesItemPanelOffset::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "visible") {
            if (val.is_boolean()) {
                out.visible = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "value") {
            if (val.is_number()) {
                out.value = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "background") {
            if (val.is_string()) {
                out.background = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "direction") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameUiTreeNodesItemBarDirection(val.get_ref<const std::string&>())) {
                    out.direction = *parsed;
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameUiTreeNodesItemBar::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["id"] = nlohmann::json(id);
    }
    if (parent.has_value()) {
        obj["parent"] = nlohmann::json(*parent);
    }
    if (anchor.has_value()) {
        obj["anchor"] = (*anchor).toJson();
    }
    if (pivot.has_value()) {
        obj["pivot"] = (*pivot).toJson();
    }
    if (offset.has_value()) {
        obj["offset"] = (*offset).toJson();
    }
    if (width.has_value()) {
        obj["width"] = nlohmann::json(*width);
    }
    if (height.has_value()) {
        obj["height"] = nlohmann::json(*height);
    }
    if (visible.has_value()) {
        obj["visible"] = nlohmann::json(*visible);
    }
    if (opacity.has_value()) {
        obj["opacity"] = nlohmann::json(*opacity);
    }
    if (value.has_value()) {
        obj["value"] = nlohmann::json(*value);
    }
    if (max.has_value()) {
        obj["max"] = nlohmann::json(*max);
    }
    if (color.has_value()) {
        obj["color"] = nlohmann::json(*color);
    }
    if (background.has_value()) {
        obj["background"] = nlohmann::json(*background);
    }
    if (direction.has_value()) {
        obj["direction"] = nlohmann::json(std::string(toJsonString(*direction)));
    }
    return obj;
}

NativeGameUiTreeNodesItem fromJson_NativeGameUiTreeNodesItem(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "panel") {
                return NativeGameUiTreeNodesItemPanel::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "text") {
                return NativeGameUiTreeNodesItemText::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "bar") {
                return NativeGameUiTreeNodesItemBar::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeGameUiTreeNodesItem(const NativeGameUiTreeNodesItem& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameUiTreeNodesItemPanel>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameUiTreeNodesItemText>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameUiTreeNodesItemBar>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameUiTree NativeGameUiTree::fromJson(const nlohmann::json& obj) {
    NativeGameUiTree out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "safeArea") {
            if (val.is_boolean()) {
                out.safeArea = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "nodes") {
            if (val.is_array()) {
                out.nodes = [&]() { std::vector<NativeGameUiTreeNodesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameUiTreeNodesItem(el)); } return v; }();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameUiTree::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (safeArea.has_value()) {
        obj["safeArea"] = nlohmann::json(*safeArea);
    }
    if (!omittedFields_.test(0)) {
        obj["nodes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (nodes)) { a.push_back(toJson_NativeGameUiTreeNodesItem(el)); } return a; }();
    }
    return obj;
}

NativeGameHudWidgetText NativeGameHudWidgetText::fromJson(const nlohmann::json& obj) {
    NativeGameHudWidgetText out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "bounds") {
            if ((val.is_array() && val.size() == 4)) {
                out.bounds = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameHudWidgetText::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(2)) {
        obj["bounds"] = [&]() { const auto& tup = (bounds); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    if (!omittedFields_.test(3)) {
        obj["text"] = nlohmann::json(text);
    }
    return obj;
}

NativeGameHudWidgetButton NativeGameHudWidgetButton::fromJson(const nlohmann::json& obj) {
    NativeGameHudWidgetButton out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "bounds") {
            if ((val.is_array() && val.size() == 4)) {
                out.bounds = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "action") {
            if (val.is_string()) {
                out.action = val.get<std::string>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameHudWidgetButton::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(2)) {
        obj["bounds"] = [&]() { const auto& tup = (bounds); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    if (!omittedFields_.test(3)) {
        obj["text"] = nlohmann::json(text);
    }
    if (!omittedFields_.test(4)) {
        obj["action"] = nlohmann::json(action);
    }
    return obj;
}

NativeGameHudWidget fromJson_NativeGameHudWidget(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "text") {
                return NativeGameHudWidgetText::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "button") {
                return NativeGameHudWidgetButton::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeGameHudWidget(const NativeGameHudWidget& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameHudWidgetText>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameHudWidgetButton>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGame3dDocument NativeGame3dDocument::fromJson(const nlohmann::json& obj) {
    NativeGame3dDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schemaVersion") {
            if (val.is_number()) {
                out.schemaVersion = detail::toInt64(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "engine") {
            if (val.is_string()) {
                out.engine = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "dimension") {
            if (val.is_string()) {
                out.dimension = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "revision") {
            if (val.is_number()) {
                out.revision = detail::toInt64(val);
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "initialSceneId") {
            if (val.is_string()) {
                out.initialSceneId = val.get<std::string>();
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scenes") {
            if (val.is_array()) {
                out.scenes = [&]() { std::vector<NativeGameScene> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameScene::fromJson(el)); } return v; }();
                out.omittedFields_.reset(7);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "prefabs") {
            if (val.is_array()) {
                out.prefabs = [&]() { std::vector<NativeGamePrefab> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGamePrefab::fromJson(el)); } return v; }();
                out.omittedFields_.reset(8);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scripts") {
            if (val.is_array()) {
                out.scripts = [&]() { std::vector<NativeGameScript> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameScript::fromJson(el)); } return v; }();
                out.omittedFields_.reset(9);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assets") {
            if (val.is_array()) {
                out.assets = [&]() { std::vector<NativeGameAsset> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameAsset::fromJson(el)); } return v; }();
                out.omittedFields_.reset(10);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "inputActions") {
            if (val.is_array()) {
                out.inputActions = [&]() { std::vector<NativeGameInputAction> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameInputAction::fromJson(el)); } return v; }();
                out.omittedFields_.reset(11);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "camera") {
            out.camera = fromJson_NativeGameCamera(val);
        }
        else if (key == "presentation") {
            if (val.is_object()) {
                out.presentation = NativeGamePresentation::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "ui") {
            if (val.is_object()) {
                out.ui = NativeGameUiTree::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "hud") {
            if (val.is_array()) {
                out.hud = [&]() { std::vector<NativeGameHudWidget> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameHudWidget(el)); } return v; }();
                out.omittedFields_.reset(12);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame3dDocument::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["schemaVersion"] = nlohmann::json(schemaVersion);
    }
    if (!omittedFields_.test(1)) {
        obj["engine"] = nlohmann::json(engine);
    }
    if (!omittedFields_.test(2)) {
        obj["dimension"] = nlohmann::json(dimension);
    }
    if (!omittedFields_.test(3)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(4)) {
        obj["title"] = nlohmann::json(title);
    }
    if (!omittedFields_.test(5)) {
        obj["revision"] = nlohmann::json(revision);
    }
    if (!omittedFields_.test(6)) {
        obj["initialSceneId"] = nlohmann::json(initialSceneId);
    }
    if (!omittedFields_.test(7)) {
        obj["scenes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (scenes)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(8)) {
        obj["prefabs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (prefabs)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(9)) {
        obj["scripts"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (scripts)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(10)) {
        obj["assets"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (assets)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(11)) {
        obj["inputActions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (inputActions)) { a.push_back((el).toJson()); } return a; }();
    }
    if (camera.has_value()) {
        obj["camera"] = toJson_NativeGameCamera(*camera);
    }
    if (presentation.has_value()) {
        obj["presentation"] = (*presentation).toJson();
    }
    if (ui.has_value()) {
        obj["ui"] = (*ui).toJson();
    }
    if (!omittedFields_.test(12)) {
        obj["hud"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (hud)) { a.push_back(toJson_NativeGameHudWidget(el)); } return a; }();
    }
    return obj;
}

NativeGame2dTransform NativeGame2dTransform::fromJson(const nlohmann::json& obj) {
    NativeGame2dTransform out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "rotation") {
            if (val.is_number()) {
                out.rotation = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scaleX") {
            if (val.is_number()) {
                out.scaleX = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scaleY") {
            if (val.is_number()) {
                out.scaleY = val.get<double>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dTransform::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(1)) {
        obj["y"] = nlohmann::json(y);
    }
    if (!omittedFields_.test(2)) {
        obj["rotation"] = nlohmann::json(rotation);
    }
    if (!omittedFields_.test(3)) {
        obj["scaleX"] = nlohmann::json(scaleX);
    }
    if (!omittedFields_.test(4)) {
        obj["scaleY"] = nlohmann::json(scaleY);
    }
    return obj;
}

NativeGame2dPrefabOverride NativeGame2dPrefabOverride::fromJson(const nlohmann::json& obj) {
    NativeGame2dPrefabOverride out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "transform") {
            if (val.is_object()) {
                out.transform = NativeGame2dTransform::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, nlohmann::json> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv); } return m; }();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "behaviors") {
            if (val.is_array()) {
                out.behaviors = [&]() { std::vector<NativeGameBehavior> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameBehavior::fromJson(el)); } return v; }();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assetIds") {
            if (val.is_array()) {
                out.assetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dPrefabOverride::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["entityId"] = nlohmann::json(entityId);
    }
    if (name.has_value()) {
        obj["name"] = nlohmann::json(*name);
    }
    if (transform.has_value()) {
        obj["transform"] = (*transform).toJson();
    }
    if (props.has_value()) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*props)) { o[mk] = mv; } return o; }();
    }
    if (behaviors.has_value()) {
        obj["behaviors"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*behaviors)) { a.push_back((el).toJson()); } return a; }();
    }
    if (assetIds.has_value()) {
        obj["assetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*assetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    return obj;
}

NativeGame2dEntityBody2dVelocity NativeGame2dEntityBody2dVelocity::fromJson(const nlohmann::json& obj) {
    NativeGame2dEntityBody2dVelocity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dEntityBody2dVelocity::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(1)) {
        obj["y"] = nlohmann::json(y);
    }
    return obj;
}

NativeGame2dEntityBody2d NativeGame2dEntityBody2d::fromJson(const nlohmann::json& obj) {
    NativeGame2dEntityBody2d out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "type") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGame2dEntityBody2dType(val.get_ref<const std::string&>())) {
                    out.type = *parsed;
                    out.omittedFields_.reset(0);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "velocity") {
            if (val.is_object()) {
                out.velocity = NativeGame2dEntityBody2dVelocity::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "gravityScale") {
            if (val.is_number()) {
                out.gravityScale = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dEntityBody2d::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["type"] = nlohmann::json(std::string(toJsonString(type)));
    }
    if (!omittedFields_.test(1)) {
        obj["velocity"] = (velocity).toJson();
    }
    if (gravityScale.has_value()) {
        obj["gravityScale"] = nlohmann::json(*gravityScale);
    }
    return obj;
}

NativeGame2dEntityCollider2d NativeGame2dEntityCollider2d::fromJson(const nlohmann::json& obj) {
    NativeGame2dEntityCollider2d out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sensor") {
            if (val.is_boolean()) {
                out.sensor = val.get<bool>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "category") {
            if (val.is_number()) {
                out.category = detail::toInt64(val);
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "mask") {
            if (val.is_number()) {
                out.mask = detail::toInt64(val);
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "oneWay") {
            if (val.is_boolean()) {
                out.oneWay = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dEntityCollider2d::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["width"] = nlohmann::json(width);
    }
    if (!omittedFields_.test(1)) {
        obj["height"] = nlohmann::json(height);
    }
    if (!omittedFields_.test(2)) {
        obj["sensor"] = nlohmann::json(sensor);
    }
    if (!omittedFields_.test(3)) {
        obj["category"] = nlohmann::json(category);
    }
    if (!omittedFields_.test(4)) {
        obj["mask"] = nlohmann::json(mask);
    }
    if (oneWay.has_value()) {
        obj["oneWay"] = nlohmann::json(*oneWay);
    }
    return obj;
}

NativeGame2dEntitySpriteFrame NativeGame2dEntitySpriteFrame::fromJson(const nlohmann::json& obj) {
    NativeGame2dEntitySpriteFrame out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = detail::toInt64(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = detail::toInt64(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = detail::toInt64(val);
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dEntitySpriteFrame::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(1)) {
        obj["y"] = nlohmann::json(y);
    }
    if (!omittedFields_.test(2)) {
        obj["width"] = nlohmann::json(width);
    }
    if (!omittedFields_.test(3)) {
        obj["height"] = nlohmann::json(height);
    }
    return obj;
}

NativeGame2dEntitySprite NativeGame2dEntitySprite::fromJson(const nlohmann::json& obj) {
    NativeGame2dEntitySprite out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "layer") {
            if (val.is_number()) {
                out.layer = detail::toInt64(val);
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "frame") {
            if (val.is_object()) {
                out.frame = NativeGame2dEntitySpriteFrame::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "tint") {
            if (val.is_string()) {
                out.tint = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "blend") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGame2dEntitySpriteBlend(val.get_ref<const std::string&>())) {
                    out.blend = *parsed;
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "unlit") {
            if (val.is_boolean()) {
                out.unlit = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "flipX") {
            if (val.is_boolean()) {
                out.flipX = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "faceMotion") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGame2dEntitySpriteFaceMotion(val.get_ref<const std::string&>())) {
                    out.faceMotion = *parsed;
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dEntitySprite::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["assetId"] = nlohmann::json(assetId);
    }
    if (!omittedFields_.test(1)) {
        obj["width"] = nlohmann::json(width);
    }
    if (!omittedFields_.test(2)) {
        obj["height"] = nlohmann::json(height);
    }
    if (!omittedFields_.test(3)) {
        obj["layer"] = nlohmann::json(layer);
    }
    if (frame.has_value()) {
        obj["frame"] = (*frame).toJson();
    }
    if (tint.has_value()) {
        obj["tint"] = nlohmann::json(*tint);
    }
    if (opacity.has_value()) {
        obj["opacity"] = nlohmann::json(*opacity);
    }
    if (blend.has_value()) {
        obj["blend"] = nlohmann::json(std::string(toJsonString(*blend)));
    }
    if (unlit.has_value()) {
        obj["unlit"] = nlohmann::json(*unlit);
    }
    if (flipX.has_value()) {
        obj["flipX"] = nlohmann::json(*flipX);
    }
    if (faceMotion.has_value()) {
        obj["faceMotion"] = nlohmann::json(std::string(toJsonString(*faceMotion)));
    }
    return obj;
}

NativeGame2dEntityAnimatorClipsValue NativeGame2dEntityAnimatorClipsValue::fromJson(const nlohmann::json& obj) {
    NativeGame2dEntityAnimatorClipsValue out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "frames") {
            if (val.is_array()) {
                out.frames = [&]() { std::vector<NativeGame2dEntitySpriteFrame> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dEntitySpriteFrame::fromJson(el)); } return v; }();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "ticksPerFrame") {
            if (val.is_number()) {
                out.ticksPerFrame = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dEntityAnimatorClipsValue::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["frames"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (frames)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(1)) {
        obj["ticksPerFrame"] = nlohmann::json(ticksPerFrame);
    }
    if (!omittedFields_.test(2)) {
        obj["loop"] = nlohmann::json(loop);
    }
    return obj;
}

NativeGame2dEntityAnimator NativeGame2dEntityAnimator::fromJson(const nlohmann::json& obj) {
    NativeGame2dEntityAnimator out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "frames") {
            if (val.is_array()) {
                out.frames = [&]() { std::vector<NativeGame2dEntitySpriteFrame> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dEntitySpriteFrame::fromJson(el)); } return v; }();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "ticksPerFrame") {
            if (val.is_number()) {
                out.ticksPerFrame = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "clips") {
            if (val.is_object()) {
                out.clips = [&]() { std::map<std::string, NativeGame2dEntityAnimatorClipsValue> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, NativeGame2dEntityAnimatorClipsValue::fromJson(mv)); } return m; }();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dEntityAnimator::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["frames"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (frames)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(1)) {
        obj["ticksPerFrame"] = nlohmann::json(ticksPerFrame);
    }
    if (!omittedFields_.test(2)) {
        obj["loop"] = nlohmann::json(loop);
    }
    if (clips.has_value()) {
        obj["clips"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (*clips)) { o[mk] = (mv).toJson(); } return o; }();
    }
    return obj;
}

NativeGame2dEntityTilemapTilesItem NativeGame2dEntityTilemapTilesItem::fromJson(const nlohmann::json& obj) {
    NativeGame2dEntityTilemapTilesItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "frame") {
            if (val.is_object()) {
                out.frame = NativeGame2dEntitySpriteFrame::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "solid") {
            if (val.is_boolean()) {
                out.solid = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "oneWay") {
            if (val.is_boolean()) {
                out.oneWay = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dEntityTilemapTilesItem::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(1)) {
        obj["y"] = nlohmann::json(y);
    }
    if (!omittedFields_.test(2)) {
        obj["width"] = nlohmann::json(width);
    }
    if (!omittedFields_.test(3)) {
        obj["height"] = nlohmann::json(height);
    }
    if (frame.has_value()) {
        obj["frame"] = (*frame).toJson();
    }
    if (solid.has_value()) {
        obj["solid"] = nlohmann::json(*solid);
    }
    if (oneWay.has_value()) {
        obj["oneWay"] = nlohmann::json(*oneWay);
    }
    return obj;
}

NativeGame2dEntityTilemap NativeGame2dEntityTilemap::fromJson(const nlohmann::json& obj) {
    NativeGame2dEntityTilemap out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "tiles") {
            if (val.is_array()) {
                out.tiles = [&]() { std::vector<NativeGame2dEntityTilemapTilesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dEntityTilemapTilesItem::fromJson(el)); } return v; }();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "layer") {
            if (val.is_number()) {
                out.layer = detail::toInt64(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "solid") {
            if (val.is_boolean()) {
                out.solid = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "category") {
            if (val.is_number()) {
                out.category = detail::toInt64(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "mask") {
            if (val.is_number()) {
                out.mask = detail::toInt64(val);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dEntityTilemap::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["assetId"] = nlohmann::json(assetId);
    }
    if (!omittedFields_.test(1)) {
        obj["tiles"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (tiles)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(2)) {
        obj["layer"] = nlohmann::json(layer);
    }
    if (solid.has_value()) {
        obj["solid"] = nlohmann::json(*solid);
    }
    if (category.has_value()) {
        obj["category"] = nlohmann::json(*category);
    }
    if (mask.has_value()) {
        obj["mask"] = nlohmann::json(*mask);
    }
    return obj;
}

NativeGame2dEntityCamera2d NativeGame2dEntityCamera2d::fromJson(const nlohmann::json& obj) {
    NativeGame2dEntityCamera2d out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "zoom") {
            if (val.is_number()) {
                out.zoom = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dEntityCamera2d::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["zoom"] = nlohmann::json(zoom);
    }
    if (!omittedFields_.test(1)) {
        obj["width"] = nlohmann::json(width);
    }
    if (!omittedFields_.test(2)) {
        obj["height"] = nlohmann::json(height);
    }
    return obj;
}

NativeGame2dEntityLight2d NativeGame2dEntityLight2d::fromJson(const nlohmann::json& obj) {
    NativeGame2dEntityLight2d out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "falloff") {
            if (val.is_number()) {
                out.falloff = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "offset") {
            if (val.is_object()) {
                out.offset = NativeGame2dEntityBody2dVelocity::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dEntityLight2d::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["color"] = nlohmann::json(color);
    }
    if (!omittedFields_.test(1)) {
        obj["intensity"] = nlohmann::json(intensity);
    }
    if (!omittedFields_.test(2)) {
        obj["radius"] = nlohmann::json(radius);
    }
    if (!omittedFields_.test(3)) {
        obj["falloff"] = nlohmann::json(falloff);
    }
    if (offset.has_value()) {
        obj["offset"] = (*offset).toJson();
    }
    return obj;
}

NativeGame2dEntity NativeGame2dEntity::fromJson(const nlohmann::json& obj) {
    NativeGame2dEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "parentId") {
            if (val.is_string()) {
                out.parentId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "prefabId") {
            if (val.is_string()) {
                out.prefabId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "prefabOverrides") {
            if (val.is_array()) {
                out.prefabOverrides = [&]() { std::vector<NativeGame2dPrefabOverride> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dPrefabOverride::fromJson(el)); } return v; }();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "transform") {
            if (val.is_object()) {
                out.transform = NativeGame2dTransform::fromJson(val);
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "body2d") {
            if (val.is_object()) {
                out.body2d = NativeGame2dEntityBody2d::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "collider2d") {
            if (val.is_object()) {
                out.collider2d = NativeGame2dEntityCollider2d::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sprite") {
            if (val.is_object()) {
                out.sprite = NativeGame2dEntitySprite::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "animator") {
            if (val.is_object()) {
                out.animator = NativeGame2dEntityAnimator::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "tilemap") {
            if (val.is_object()) {
                out.tilemap = NativeGame2dEntityTilemap::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "camera2d") {
            if (val.is_object()) {
                out.camera2d = NativeGame2dEntityCamera2d::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "light2d") {
            if (val.is_object()) {
                out.light2d = NativeGame2dEntityLight2d::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "gameplay") {
            if (val.is_object()) {
                out.gameplay = NativeGameGameplay::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, nlohmann::json> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv); } return m; }();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assetIds") {
            if (val.is_array()) {
                out.assetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "behaviors") {
            if (val.is_array()) {
                out.behaviors = [&]() { std::vector<NativeGameBehavior> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameBehavior::fromJson(el)); } return v; }();
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dEntity::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["name"] = nlohmann::json(name);
    }
    if (parentId.has_value()) {
        obj["parentId"] = nlohmann::json(*parentId);
    }
    if (prefabId.has_value()) {
        obj["prefabId"] = nlohmann::json(*prefabId);
    }
    if (!omittedFields_.test(2)) {
        obj["prefabOverrides"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (prefabOverrides)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(3)) {
        obj["transform"] = (transform).toJson();
    }
    if (body2d.has_value()) {
        obj["body2d"] = (*body2d).toJson();
    }
    if (collider2d.has_value()) {
        obj["collider2d"] = (*collider2d).toJson();
    }
    if (sprite.has_value()) {
        obj["sprite"] = (*sprite).toJson();
    }
    if (animator.has_value()) {
        obj["animator"] = (*animator).toJson();
    }
    if (tilemap.has_value()) {
        obj["tilemap"] = (*tilemap).toJson();
    }
    if (camera2d.has_value()) {
        obj["camera2d"] = (*camera2d).toJson();
    }
    if (light2d.has_value()) {
        obj["light2d"] = (*light2d).toJson();
    }
    if (gameplay.has_value()) {
        obj["gameplay"] = (*gameplay).toJson();
    }
    if (!omittedFields_.test(4)) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (props)) { o[mk] = mv; } return o; }();
    }
    if (!omittedFields_.test(5)) {
        obj["assetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (assetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!omittedFields_.test(6)) {
        obj["behaviors"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (behaviors)) { a.push_back((el).toJson()); } return a; }();
    }
    return obj;
}

NativeGame2dVector NativeGame2dVector::fromJson(const nlohmann::json& obj) {
    NativeGame2dVector out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dVector::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(1)) {
        obj["y"] = nlohmann::json(y);
    }
    return obj;
}

NativeGame2dSceneLightingAmbient NativeGame2dSceneLightingAmbient::fromJson(const nlohmann::json& obj) {
    NativeGame2dSceneLightingAmbient out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dSceneLightingAmbient::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["color"] = nlohmann::json(color);
    }
    if (!omittedFields_.test(1)) {
        obj["intensity"] = nlohmann::json(intensity);
    }
    return obj;
}

NativeGame2dSceneLightingPointsItem NativeGame2dSceneLightingPointsItem::fromJson(const nlohmann::json& obj) {
    NativeGame2dSceneLightingPointsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "color") {
            if (val.is_string()) {
                out.color = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "intensity") {
            if (val.is_number()) {
                out.intensity = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "radius") {
            if (val.is_number()) {
                out.radius = val.get<double>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "falloff") {
            if (val.is_number()) {
                out.falloff = val.get<double>();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dSceneLightingPointsItem::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(1)) {
        obj["y"] = nlohmann::json(y);
    }
    if (!omittedFields_.test(2)) {
        obj["color"] = nlohmann::json(color);
    }
    if (!omittedFields_.test(3)) {
        obj["intensity"] = nlohmann::json(intensity);
    }
    if (!omittedFields_.test(4)) {
        obj["radius"] = nlohmann::json(radius);
    }
    if (!omittedFields_.test(5)) {
        obj["falloff"] = nlohmann::json(falloff);
    }
    return obj;
}

NativeGame2dSceneLighting NativeGame2dSceneLighting::fromJson(const nlohmann::json& obj) {
    NativeGame2dSceneLighting out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "required") {
            if (val.is_boolean()) {
                out.required = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "ambient") {
            if (val.is_object()) {
                out.ambient = NativeGame2dSceneLightingAmbient::fromJson(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "points") {
            if (val.is_array()) {
                out.points = [&]() { std::vector<NativeGame2dSceneLightingPointsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dSceneLightingPointsItem::fromJson(el)); } return v; }();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dSceneLighting::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (required.has_value()) {
        obj["required"] = nlohmann::json(*required);
    }
    if (!omittedFields_.test(0)) {
        obj["ambient"] = (ambient).toJson();
    }
    if (!omittedFields_.test(1)) {
        obj["points"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (points)) { a.push_back((el).toJson()); } return a; }();
    }
    return obj;
}

NativeGame2dSceneBackgroundsItemParallax NativeGame2dSceneBackgroundsItemParallax::fromJson(const nlohmann::json& obj) {
    NativeGame2dSceneBackgroundsItemParallax out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dSceneBackgroundsItemParallax::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(1)) {
        obj["y"] = nlohmann::json(y);
    }
    return obj;
}

NativeGame2dSceneBackgroundsItem NativeGame2dSceneBackgroundsItem::fromJson(const nlohmann::json& obj) {
    NativeGame2dSceneBackgroundsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "layer") {
            if (val.is_number()) {
                out.layer = detail::toInt64(val);
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "origin") {
            if (val.is_object()) {
                out.origin = NativeGame2dEntityBody2dVelocity::fromJson(val);
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "parallax") {
            if (val.is_object()) {
                out.parallax = NativeGame2dSceneBackgroundsItemParallax::fromJson(val);
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scrollRate") {
            if (val.is_object()) {
                out.scrollRate = NativeGame2dEntityBody2dVelocity::fromJson(val);
                out.omittedFields_.reset(7);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "mode") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGame2dSceneBackgroundsItemMode(val.get_ref<const std::string&>())) {
                    out.mode = *parsed;
                    out.omittedFields_.reset(8);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "frame") {
            if (val.is_object()) {
                out.frame = NativeGame2dEntitySpriteFrame::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sampling") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGame2dSceneBackgroundsItemSampling(val.get_ref<const std::string&>())) {
                    out.sampling = *parsed;
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dSceneBackgroundsItem::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["assetId"] = nlohmann::json(assetId);
    }
    if (!omittedFields_.test(2)) {
        obj["width"] = nlohmann::json(width);
    }
    if (!omittedFields_.test(3)) {
        obj["height"] = nlohmann::json(height);
    }
    if (!omittedFields_.test(4)) {
        obj["layer"] = nlohmann::json(layer);
    }
    if (!omittedFields_.test(5)) {
        obj["origin"] = (origin).toJson();
    }
    if (!omittedFields_.test(6)) {
        obj["parallax"] = (parallax).toJson();
    }
    if (!omittedFields_.test(7)) {
        obj["scrollRate"] = (scrollRate).toJson();
    }
    if (!omittedFields_.test(8)) {
        obj["mode"] = nlohmann::json(std::string(toJsonString(mode)));
    }
    if (frame.has_value()) {
        obj["frame"] = (*frame).toJson();
    }
    if (sampling.has_value()) {
        obj["sampling"] = nlohmann::json(std::string(toJsonString(*sampling)));
    }
    return obj;
}

NativeGame2dScene NativeGame2dScene::fromJson(const nlohmann::json& obj) {
    NativeGame2dScene out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entities") {
            if (val.is_array()) {
                out.entities = [&]() { std::vector<NativeGame2dEntity> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dEntity::fromJson(el)); } return v; }();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "gravity") {
            if (val.is_object()) {
                out.gravity = NativeGame2dVector::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "lighting") {
            if (val.is_object()) {
                out.lighting = NativeGame2dSceneLighting::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "backgrounds") {
            if (val.is_array()) {
                out.backgrounds = [&]() { std::vector<NativeGame2dSceneBackgroundsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dSceneBackgroundsItem::fromJson(el)); } return v; }();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dScene::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["name"] = nlohmann::json(name);
    }
    if (!omittedFields_.test(2)) {
        obj["entities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (entities)) { a.push_back((el).toJson()); } return a; }();
    }
    if (gravity.has_value()) {
        obj["gravity"] = (*gravity).toJson();
    }
    if (lighting.has_value()) {
        obj["lighting"] = (*lighting).toJson();
    }
    if (backgrounds.has_value()) {
        obj["backgrounds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (*backgrounds)) { a.push_back((el).toJson()); } return a; }();
    }
    return obj;
}

NativeGame2dPrefab NativeGame2dPrefab::fromJson(const nlohmann::json& obj) {
    NativeGame2dPrefab out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entities") {
            if (val.is_array()) {
                out.entities = [&]() { std::vector<NativeGame2dEntity> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dEntity::fromJson(el)); } return v; }();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dPrefab::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["name"] = nlohmann::json(name);
    }
    if (!omittedFields_.test(2)) {
        obj["entities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (entities)) { a.push_back((el).toJson()); } return a; }();
    }
    return obj;
}

NativeGame2dAssetPivot NativeGame2dAssetPivot::fromJson(const nlohmann::json& obj) {
    NativeGame2dAssetPivot out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dAssetPivot::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(1)) {
        obj["y"] = nlohmann::json(y);
    }
    return obj;
}

NativeGame2dAssetTrim NativeGame2dAssetTrim::fromJson(const nlohmann::json& obj) {
    NativeGame2dAssetTrim out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "sourceWidth") {
            if (val.is_number()) {
                out.sourceWidth = detail::toInt64(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sourceHeight") {
            if (val.is_number()) {
                out.sourceHeight = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "x") {
            if (val.is_number()) {
                out.x = detail::toInt64(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = detail::toInt64(val);
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dAssetTrim::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["sourceWidth"] = nlohmann::json(sourceWidth);
    }
    if (!omittedFields_.test(1)) {
        obj["sourceHeight"] = nlohmann::json(sourceHeight);
    }
    if (!omittedFields_.test(2)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(3)) {
        obj["y"] = nlohmann::json(y);
    }
    return obj;
}

NativeGame2dAsset NativeGame2dAsset::fromJson(const nlohmann::json& obj) {
    NativeGame2dAsset out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameAssetKind(val.get_ref<const std::string&>())) {
                    out.kind = *parsed;
                    out.omittedFields_.reset(1);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "digest") {
            if (val.is_string()) {
                out.digest = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "path") {
            if (val.is_string()) {
                out.path = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "size") {
            if (val.is_number()) {
                out.size = detail::toInt64(val);
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "dependencies") {
            if (val.is_array()) {
                out.dependencies = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "importSettings") {
            if (val.is_object()) {
                out.importSettings = NativeGameAssetImportSettings::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sampling") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGame2dAssetSampling(val.get_ref<const std::string&>())) {
                    out.sampling = *parsed;
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "pivot") {
            if (val.is_object()) {
                out.pivot = NativeGame2dAssetPivot::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "trim") {
            if (val.is_object()) {
                out.trim = NativeGame2dAssetTrim::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dAsset::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["kind"] = nlohmann::json(std::string(toJsonString(kind)));
    }
    if (!omittedFields_.test(2)) {
        obj["digest"] = nlohmann::json(digest);
    }
    if (!omittedFields_.test(3)) {
        obj["path"] = nlohmann::json(path);
    }
    if (!omittedFields_.test(4)) {
        obj["size"] = nlohmann::json(size);
    }
    if (!omittedFields_.test(5)) {
        obj["dependencies"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (dependencies)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (importSettings.has_value()) {
        obj["importSettings"] = (*importSettings).toJson();
    }
    if (sampling.has_value()) {
        obj["sampling"] = nlohmann::json(std::string(toJsonString(*sampling)));
    }
    if (pivot.has_value()) {
        obj["pivot"] = (*pivot).toJson();
    }
    if (trim.has_value()) {
        obj["trim"] = (*trim).toJson();
    }
    return obj;
}

NativeGame2dDocument NativeGame2dDocument::fromJson(const nlohmann::json& obj) {
    NativeGame2dDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "schemaVersion") {
            if (val.is_number()) {
                out.schemaVersion = detail::toInt64(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "engine") {
            if (val.is_string()) {
                out.engine = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "dimension") {
            if (val.is_string()) {
                out.dimension = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "revision") {
            if (val.is_number()) {
                out.revision = detail::toInt64(val);
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "initialSceneId") {
            if (val.is_string()) {
                out.initialSceneId = val.get<std::string>();
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scenes") {
            if (val.is_array()) {
                out.scenes = [&]() { std::vector<NativeGame2dScene> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dScene::fromJson(el)); } return v; }();
                out.omittedFields_.reset(7);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "prefabs") {
            if (val.is_array()) {
                out.prefabs = [&]() { std::vector<NativeGame2dPrefab> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dPrefab::fromJson(el)); } return v; }();
                out.omittedFields_.reset(8);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scripts") {
            if (val.is_array()) {
                out.scripts = [&]() { std::vector<NativeGameScript> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameScript::fromJson(el)); } return v; }();
                out.omittedFields_.reset(9);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assets") {
            if (val.is_array()) {
                out.assets = [&]() { std::vector<NativeGame2dAsset> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dAsset::fromJson(el)); } return v; }();
                out.omittedFields_.reset(10);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "inputActions") {
            if (val.is_array()) {
                out.inputActions = [&]() { std::vector<NativeGameInputAction> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameInputAction::fromJson(el)); } return v; }();
                out.omittedFields_.reset(11);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "hud") {
            if (val.is_array()) {
                out.hud = [&]() { std::vector<NativeGameHudWidget> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameHudWidget(el)); } return v; }();
                out.omittedFields_.reset(12);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "gravity") {
            if (val.is_object()) {
                out.gravity = NativeGame2dVector::fromJson(val);
                out.omittedFields_.reset(13);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "healthEntityId") {
            if (val.is_string()) {
                out.healthEntityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "camera2d") {
            if (val.is_object()) {
                out.camera2d = NativeGame2dEntityCamera2d::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "lighting") {
            if (val.is_object()) {
                out.lighting = NativeGame2dSceneLighting::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "backgrounds") {
            if (val.is_array()) {
                out.backgrounds = [&]() { std::vector<NativeGame2dSceneBackgroundsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dSceneBackgroundsItem::fromJson(el)); } return v; }();
                out.omittedFields_.reset(14);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dDocument::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["schemaVersion"] = nlohmann::json(schemaVersion);
    }
    if (!omittedFields_.test(1)) {
        obj["engine"] = nlohmann::json(engine);
    }
    if (!omittedFields_.test(2)) {
        obj["dimension"] = nlohmann::json(dimension);
    }
    if (!omittedFields_.test(3)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(4)) {
        obj["title"] = nlohmann::json(title);
    }
    if (!omittedFields_.test(5)) {
        obj["revision"] = nlohmann::json(revision);
    }
    if (!omittedFields_.test(6)) {
        obj["initialSceneId"] = nlohmann::json(initialSceneId);
    }
    if (!omittedFields_.test(7)) {
        obj["scenes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (scenes)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(8)) {
        obj["prefabs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (prefabs)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(9)) {
        obj["scripts"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (scripts)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(10)) {
        obj["assets"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (assets)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(11)) {
        obj["inputActions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (inputActions)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(12)) {
        obj["hud"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (hud)) { a.push_back(toJson_NativeGameHudWidget(el)); } return a; }();
    }
    if (!omittedFields_.test(13)) {
        obj["gravity"] = (gravity).toJson();
    }
    if (healthEntityId.has_value()) {
        obj["healthEntityId"] = nlohmann::json(*healthEntityId);
    }
    if (camera2d.has_value()) {
        obj["camera2d"] = (*camera2d).toJson();
    }
    if (lighting.has_value()) {
        obj["lighting"] = (*lighting).toJson();
    }
    if (!omittedFields_.test(14)) {
        obj["backgrounds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (backgrounds)) { a.push_back((el).toJson()); } return a; }();
    }
    return obj;
}

NativeGameDocument fromJson_NativeGameDocument(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("dimension");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "3d") {
                return NativeGame3dDocument::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "2d") {
                return NativeGame2dDocument::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeGameDocument(const NativeGameDocument& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGame3dDocument>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dDocument>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameScriptCommandSpawn NativeGameScriptCommandSpawn::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandSpawn out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entity") {
            if (val.is_object()) {
                out.entity = NativeGameEntity::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandSpawn::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["entity"] = (entity).toJson();
    }
    return obj;
}

NativeGameScriptCommandDespawn NativeGameScriptCommandDespawn::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandDespawn out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandDespawn::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    return obj;
}

NativeGameScriptCommandSetPosition NativeGameScriptCommandSetPosition::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandSetPosition out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "position") {
            if ((val.is_array() && val.size() == 3)) {
                out.position = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandSetPosition::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["position"] = [&]() { const auto& tup = (position); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

NativeGameScriptCommandSetVelocity NativeGameScriptCommandSetVelocity::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandSetVelocity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "velocity") {
            if ((val.is_array() && val.size() == 3)) {
                out.velocity = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandSetVelocity::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["velocity"] = [&]() { const auto& tup = (velocity); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

NativeGameScriptCommandApplyImpulse NativeGameScriptCommandApplyImpulse::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandApplyImpulse out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "impulse") {
            if ((val.is_array() && val.size() == 3)) {
                out.impulse = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandApplyImpulse::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["impulse"] = [&]() { const auto& tup = (impulse); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

NativeGameScriptCommandMove NativeGameScriptCommandMove::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandMove out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "direction") {
            if ((val.is_array() && val.size() == 3)) {
                out.direction = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "jump") {
            if (val.is_boolean()) {
                out.jump = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandMove::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["direction"] = [&]() { const auto& tup = (direction); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (jump.has_value()) {
        obj["jump"] = nlohmann::json(*jump);
    }
    return obj;
}

NativeGameScriptCommandEmit NativeGameScriptCommandEmit::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandEmit out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "data") {
            out.data = val;
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandEmit::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["name"] = nlohmann::json(name);
    }
    if (data.has_value()) {
        obj["data"] = *data;
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    return obj;
}

NativeGameScriptCommandQuery NativeGameScriptCommandQuery::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandQuery out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "queryId") {
            if (val.is_string()) {
                out.queryId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "origin") {
            if ((val.is_array() && val.size() == 3)) {
                out.origin = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "direction") {
            if ((val.is_array() && val.size() == 3)) {
                out.direction = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "maxDistance") {
            if (val.is_number()) {
                out.maxDistance = val.get<double>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandQuery::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["queryId"] = nlohmann::json(queryId);
    }
    if (!omittedFields_.test(2)) {
        obj["origin"] = [&]() { const auto& tup = (origin); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!omittedFields_.test(3)) {
        obj["direction"] = [&]() { const auto& tup = (direction); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!omittedFields_.test(4)) {
        obj["maxDistance"] = nlohmann::json(maxDistance);
    }
    return obj;
}

NativeGameScriptCommandScore NativeGameScriptCommandScore::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandScore out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "amount") {
            if (val.is_number()) {
                out.amount = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandScore::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["amount"] = nlohmann::json(amount);
    }
    return obj;
}

NativeGameScriptCommandHealth NativeGameScriptCommandHealth::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandHealth out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "amount") {
            if (val.is_number()) {
                out.amount = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandHealth::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["amount"] = nlohmann::json(amount);
    }
    return obj;
}

NativeGameScriptCommandTransition NativeGameScriptCommandTransition::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandTransition out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandTransition::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["sceneId"] = nlohmann::json(sceneId);
    }
    return obj;
}

NativeGameScriptCommandAudio NativeGameScriptCommandAudio::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandAudio out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "volume") {
            if (val.is_number()) {
                out.volume = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "bus") {
            if (val.is_string()) {
                out.bus = val.get<std::string>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "music") {
            if (val.is_boolean()) {
                out.music = val.get<bool>();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "position") {
            if ((val.is_array() && val.size() == 3)) {
                out.position = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandAudio::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (id.has_value()) {
        obj["id"] = nlohmann::json(*id);
    }
    if (!omittedFields_.test(1)) {
        obj["assetId"] = nlohmann::json(assetId);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(2)) {
        obj["volume"] = nlohmann::json(volume);
    }
    if (!omittedFields_.test(3)) {
        obj["loop"] = nlohmann::json(loop);
    }
    if (!omittedFields_.test(4)) {
        obj["bus"] = nlohmann::json(bus);
    }
    if (!omittedFields_.test(5)) {
        obj["music"] = nlohmann::json(music);
    }
    if (position.has_value()) {
        obj["position"] = [&]() { const auto& tup = (*position); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

NativeGameScriptCommandStopAudio NativeGameScriptCommandStopAudio::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandStopAudio out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "voiceId") {
            if (val.is_string()) {
                out.voiceId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandStopAudio::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["voiceId"] = nlohmann::json(voiceId);
    }
    return obj;
}

NativeGameScriptCommandParticles NativeGameScriptCommandParticles::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandParticles out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "position") {
            if ((val.is_array() && val.size() == 3)) {
                out.position = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandParticles::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["count"] = nlohmann::json(count);
    }
    if (position.has_value()) {
        obj["position"] = [&]() { const auto& tup = (*position); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

NativeSaveCommand NativeSaveCommand::fromJson(const nlohmann::json& obj) {
    NativeSaveCommand out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scope") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeSaveScope(val.get_ref<const std::string&>())) {
                    out.scope = *parsed;
                    out.omittedFields_.reset(1);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "slot") {
            if (val.is_string()) {
                out.slot = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "data") {
            if (val.is_object()) {
                out.data = [&]() { std::map<std::string, nlohmann::json> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv); } return m; }();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeSaveCommand::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["scope"] = nlohmann::json(std::string(toJsonString(scope)));
    }
    if (!omittedFields_.test(2)) {
        obj["slot"] = nlohmann::json(slot);
    }
    if (!omittedFields_.test(3)) {
        obj["data"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (data)) { o[mk] = mv; } return o; }();
    }
    return obj;
}

NativeLoadCommand NativeLoadCommand::fromJson(const nlohmann::json& obj) {
    NativeLoadCommand out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scope") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeSaveScope(val.get_ref<const std::string&>())) {
                    out.scope = *parsed;
                    out.omittedFields_.reset(1);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "slot") {
            if (val.is_string()) {
                out.slot = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeLoadCommand::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["scope"] = nlohmann::json(std::string(toJsonString(scope)));
    }
    if (!omittedFields_.test(2)) {
        obj["slot"] = nlohmann::json(slot);
    }
    return obj;
}

NativeGameScriptCommandUi NativeGameScriptCommandUi::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandUi out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "text") {
            if (val.is_string()) {
                out.text = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "value") {
            if (val.is_number()) {
                out.value = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "max") {
            if (val.is_number()) {
                out.max = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "visible") {
            if (val.is_boolean()) {
                out.visible = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandUi::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["id"] = nlohmann::json(id);
    }
    if (text.has_value()) {
        obj["text"] = nlohmann::json(*text);
    }
    if (value.has_value()) {
        obj["value"] = nlohmann::json(*value);
    }
    if (max.has_value()) {
        obj["max"] = nlohmann::json(*max);
    }
    if (visible.has_value()) {
        obj["visible"] = nlohmann::json(*visible);
    }
    return obj;
}

NativeGameScriptCommandEmitParticles NativeGameScriptCommandEmitParticles::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandEmitParticles out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "emitter") {
            if (val.is_string()) {
                out.emitter = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandEmitParticles::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (emitter.has_value()) {
        obj["emitter"] = nlohmann::json(*emitter);
    }
    if (count.has_value()) {
        obj["count"] = nlohmann::json(*count);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    return obj;
}

NativeGameScriptCommandSetVisual NativeGameScriptCommandSetVisual::fromJson(const nlohmann::json& obj) {
    NativeGameScriptCommandSetVisual out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "rotation") {
            if ((val.is_array() && val.size() == 4)) {
                out.rotation = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameScriptCommandSetVisual::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["rotation"] = [&]() { const auto& tup = (rotation); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    return obj;
}

NativeGameScriptCommand fromJson_NativeGameScriptCommand(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "spawn") {
                return NativeGameScriptCommandSpawn::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "despawn") {
                return NativeGameScriptCommandDespawn::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setPosition") {
                return NativeGameScriptCommandSetPosition::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setVelocity") {
                return NativeGameScriptCommandSetVelocity::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "applyImpulse") {
                return NativeGameScriptCommandApplyImpulse::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "move") {
                return NativeGameScriptCommandMove::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "emit") {
                return NativeGameScriptCommandEmit::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "query") {
                return NativeGameScriptCommandQuery::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "score") {
                return NativeGameScriptCommandScore::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "health") {
                return NativeGameScriptCommandHealth::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "transition") {
                return NativeGameScriptCommandTransition::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "audio") {
                return NativeGameScriptCommandAudio::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "stopAudio") {
                return NativeGameScriptCommandStopAudio::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "particles") {
                return NativeGameScriptCommandParticles::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "save") {
                return NativeSaveCommand::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "load") {
                return NativeLoadCommand::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "ui") {
                return NativeGameScriptCommandUi::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "emitParticles") {
                return NativeGameScriptCommandEmitParticles::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setVisual") {
                return NativeGameScriptCommandSetVisual::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeGameScriptCommand(const NativeGameScriptCommand& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameScriptCommandSpawn>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandDespawn>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandSetPosition>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandSetVelocity>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandApplyImpulse>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandMove>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandEmit>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandQuery>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandScore>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandHealth>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandTransition>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandAudio>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandStopAudio>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandParticles>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeSaveCommand>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeLoadCommand>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandUi>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandEmitParticles>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandSetVisual>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGame2dScriptCommandSpawn NativeGame2dScriptCommandSpawn::fromJson(const nlohmann::json& obj) {
    NativeGame2dScriptCommandSpawn out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entity") {
            if (val.is_object()) {
                out.entity = NativeGame2dEntity::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dScriptCommandSpawn::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["entity"] = (entity).toJson();
    }
    return obj;
}

NativeGame2dScriptCommandPlayAnimation NativeGame2dScriptCommandPlayAnimation::fromJson(const nlohmann::json& obj) {
    NativeGame2dScriptCommandPlayAnimation out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "clip") {
            if (val.is_string()) {
                out.clip = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dScriptCommandPlayAnimation::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["clip"] = nlohmann::json(clip);
    }
    return obj;
}

NativeGame2dVisualOverride NativeGame2dVisualOverride::fromJson(const nlohmann::json& obj) {
    NativeGame2dVisualOverride out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "frame") {
            if (val.is_object()) {
                out.frame = NativeGame2dEntitySpriteFrame::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "tint") {
            if (val.is_string()) {
                out.tint = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "flipX") {
            if (val.is_boolean()) {
                out.flipX = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "rotation") {
            if (val.is_number()) {
                out.rotation = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scaleX") {
            if (val.is_number()) {
                out.scaleX = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scaleY") {
            if (val.is_number()) {
                out.scaleY = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dVisualOverride::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (frame.has_value()) {
        obj["frame"] = (*frame).toJson();
    }
    if (tint.has_value()) {
        obj["tint"] = nlohmann::json(*tint);
    }
    if (opacity.has_value()) {
        obj["opacity"] = nlohmann::json(*opacity);
    }
    if (flipX.has_value()) {
        obj["flipX"] = nlohmann::json(*flipX);
    }
    if (rotation.has_value()) {
        obj["rotation"] = nlohmann::json(*rotation);
    }
    if (scaleX.has_value()) {
        obj["scaleX"] = nlohmann::json(*scaleX);
    }
    if (scaleY.has_value()) {
        obj["scaleY"] = nlohmann::json(*scaleY);
    }
    return obj;
}

NativeGame2dScriptCommandSetVisual NativeGame2dScriptCommandSetVisual::fromJson(const nlohmann::json& obj) {
    NativeGame2dScriptCommandSetVisual out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "visual") {
            if (val.is_object()) {
                out.visual = NativeGame2dVisualOverride::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dScriptCommandSetVisual::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["visual"] = (visual).toJson();
    }
    return obj;
}

NativeGame2dScriptCommandSetPosition NativeGame2dScriptCommandSetPosition::fromJson(const nlohmann::json& obj) {
    NativeGame2dScriptCommandSetPosition out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "position") {
            if (val.is_object()) {
                out.position = NativeGame2dVector::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dScriptCommandSetPosition::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["position"] = (position).toJson();
    }
    return obj;
}

NativeGame2dScriptCommandSetVelocity NativeGame2dScriptCommandSetVelocity::fromJson(const nlohmann::json& obj) {
    NativeGame2dScriptCommandSetVelocity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "velocity") {
            if (val.is_object()) {
                out.velocity = NativeGame2dVector::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dScriptCommandSetVelocity::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["velocity"] = (velocity).toJson();
    }
    return obj;
}

NativeGame2dScriptCommandMove NativeGame2dScriptCommandMove::fromJson(const nlohmann::json& obj) {
    NativeGame2dScriptCommandMove out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "direction") {
            if (val.is_object()) {
                out.direction = NativeGame2dVector::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dScriptCommandMove::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["direction"] = (direction).toJson();
    }
    return obj;
}

NativeGame2dScriptCommandQuery NativeGame2dScriptCommandQuery::fromJson(const nlohmann::json& obj) {
    NativeGame2dScriptCommandQuery out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "queryId") {
            if (val.is_string()) {
                out.queryId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "origin") {
            if (val.is_object()) {
                out.origin = NativeGame2dVector::fromJson(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "direction") {
            if (val.is_object()) {
                out.direction = NativeGame2dVector::fromJson(val);
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "maxDistance") {
            if (val.is_number()) {
                out.maxDistance = val.get<double>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dScriptCommandQuery::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["queryId"] = nlohmann::json(queryId);
    }
    if (!omittedFields_.test(2)) {
        obj["origin"] = (origin).toJson();
    }
    if (!omittedFields_.test(3)) {
        obj["direction"] = (direction).toJson();
    }
    if (!omittedFields_.test(4)) {
        obj["maxDistance"] = nlohmann::json(maxDistance);
    }
    return obj;
}

NativeGame2dScriptCommandAudio NativeGame2dScriptCommandAudio::fromJson(const nlohmann::json& obj) {
    NativeGame2dScriptCommandAudio out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "volume") {
            if (val.is_number()) {
                out.volume = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "bus") {
            if (val.is_string()) {
                out.bus = val.get<std::string>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "music") {
            if (val.is_boolean()) {
                out.music = val.get<bool>();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "position") {
            if (val.is_object()) {
                out.position = NativeGame2dVector::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dScriptCommandAudio::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (id.has_value()) {
        obj["id"] = nlohmann::json(*id);
    }
    if (!omittedFields_.test(1)) {
        obj["assetId"] = nlohmann::json(assetId);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(2)) {
        obj["volume"] = nlohmann::json(volume);
    }
    if (!omittedFields_.test(3)) {
        obj["loop"] = nlohmann::json(loop);
    }
    if (!omittedFields_.test(4)) {
        obj["bus"] = nlohmann::json(bus);
    }
    if (!omittedFields_.test(5)) {
        obj["music"] = nlohmann::json(music);
    }
    if (position.has_value()) {
        obj["position"] = (*position).toJson();
    }
    return obj;
}

NativeGame2dScriptCommandParticles NativeGame2dScriptCommandParticles::fromJson(const nlohmann::json& obj) {
    NativeGame2dScriptCommandParticles out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "position") {
            if (val.is_object()) {
                out.position = NativeGame2dVector::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dScriptCommandParticles::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["count"] = nlohmann::json(count);
    }
    if (position.has_value()) {
        obj["position"] = (*position).toJson();
    }
    return obj;
}

NativeGame2dScriptCommand fromJson_NativeGame2dScriptCommand(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "despawn") {
                return NativeGameScriptCommandDespawn::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "emit") {
                return NativeGameScriptCommandEmit::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "score") {
                return NativeGameScriptCommandScore::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "health") {
                return NativeGameScriptCommandHealth::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "transition") {
                return NativeGameScriptCommandTransition::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "stopAudio") {
                return NativeGameScriptCommandStopAudio::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "spawn") {
                return NativeGame2dScriptCommandSpawn::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "playAnimation") {
                return NativeGame2dScriptCommandPlayAnimation::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setVisual") {
                return NativeGame2dScriptCommandSetVisual::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setPosition") {
                return NativeGame2dScriptCommandSetPosition::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setVelocity") {
                return NativeGame2dScriptCommandSetVelocity::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "move") {
                return NativeGame2dScriptCommandMove::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "query") {
                return NativeGame2dScriptCommandQuery::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "audio") {
                return NativeGame2dScriptCommandAudio::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "particles") {
                return NativeGame2dScriptCommandParticles::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "save") {
                return NativeSaveCommand::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "load") {
                return NativeLoadCommand::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeGame2dScriptCommand(const NativeGame2dScriptCommand& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameScriptCommandDespawn>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandEmit>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandScore>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandHealth>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandTransition>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameScriptCommandStopAudio>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandSpawn>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandPlayAnimation>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandSetVisual>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandSetPosition>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandSetVelocity>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandMove>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandQuery>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandAudio>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dScriptCommandParticles>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeSaveCommand>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeLoadCommand>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameOperationAddScene NativeGameOperationAddScene::fromJson(const nlohmann::json& obj) {
    NativeGameOperationAddScene out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scene") {
            if (val.is_object()) {
                out.scene = NativeGameScene::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationAddScene::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["scene"] = (scene).toJson();
    }
    return obj;
}

NativeGameOperationRemoveScene NativeGameOperationRemoveScene::fromJson(const nlohmann::json& obj) {
    NativeGameOperationRemoveScene out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationRemoveScene::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["sceneId"] = nlohmann::json(sceneId);
    }
    return obj;
}

NativeGameOperationAddEntity NativeGameOperationAddEntity::fromJson(const nlohmann::json& obj) {
    NativeGameOperationAddEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entity") {
            if (val.is_object()) {
                out.entity = NativeGameEntity::fromJson(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationAddEntity::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["sceneId"] = nlohmann::json(sceneId);
    }
    if (!omittedFields_.test(2)) {
        obj["entity"] = (entity).toJson();
    }
    return obj;
}

NativeGameOperationUpdateEntity NativeGameOperationUpdateEntity::fromJson(const nlohmann::json& obj) {
    NativeGameOperationUpdateEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entity") {
            if (val.is_object()) {
                out.entity = NativeGameEntity::fromJson(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationUpdateEntity::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["sceneId"] = nlohmann::json(sceneId);
    }
    if (!omittedFields_.test(2)) {
        obj["entity"] = (entity).toJson();
    }
    return obj;
}

NativeGameOperationRemoveEntity NativeGameOperationRemoveEntity::fromJson(const nlohmann::json& obj) {
    NativeGameOperationRemoveEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationRemoveEntity::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["sceneId"] = nlohmann::json(sceneId);
    }
    if (!omittedFields_.test(2)) {
        obj["entityId"] = nlohmann::json(entityId);
    }
    return obj;
}

NativeGameOperationCloneEntity NativeGameOperationCloneEntity::fromJson(const nlohmann::json& obj) {
    NativeGameOperationCloneEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "newId") {
            if (val.is_string()) {
                out.newId = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationCloneEntity::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["sceneId"] = nlohmann::json(sceneId);
    }
    if (!omittedFields_.test(2)) {
        obj["entityId"] = nlohmann::json(entityId);
    }
    if (!omittedFields_.test(3)) {
        obj["newId"] = nlohmann::json(newId);
    }
    return obj;
}

NativeGameOperationAddPrefab NativeGameOperationAddPrefab::fromJson(const nlohmann::json& obj) {
    NativeGameOperationAddPrefab out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "prefab") {
            if (val.is_object()) {
                out.prefab = NativeGamePrefab::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationAddPrefab::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["prefab"] = (prefab).toJson();
    }
    return obj;
}

NativeGameOperationRemovePrefab NativeGameOperationRemovePrefab::fromJson(const nlohmann::json& obj) {
    NativeGameOperationRemovePrefab out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "prefabId") {
            if (val.is_string()) {
                out.prefabId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationRemovePrefab::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["prefabId"] = nlohmann::json(prefabId);
    }
    return obj;
}

NativeGameOperationSetScript NativeGameOperationSetScript::fromJson(const nlohmann::json& obj) {
    NativeGameOperationSetScript out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "script") {
            if (val.is_object()) {
                out.script = NativeGameScript::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationSetScript::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["script"] = (script).toJson();
    }
    return obj;
}

NativeGameOperationRemoveScript NativeGameOperationRemoveScript::fromJson(const nlohmann::json& obj) {
    NativeGameOperationRemoveScript out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scriptId") {
            if (val.is_string()) {
                out.scriptId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationRemoveScript::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["scriptId"] = nlohmann::json(scriptId);
    }
    return obj;
}

NativeGameOperationSetAsset NativeGameOperationSetAsset::fromJson(const nlohmann::json& obj) {
    NativeGameOperationSetAsset out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "asset") {
            if (val.is_object()) {
                out.asset = NativeGameAsset::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationSetAsset::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["asset"] = (asset).toJson();
    }
    return obj;
}

NativeGameOperationRemoveAsset NativeGameOperationRemoveAsset::fromJson(const nlohmann::json& obj) {
    NativeGameOperationRemoveAsset out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationRemoveAsset::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["assetId"] = nlohmann::json(assetId);
    }
    return obj;
}

NativeGameOperationSetInputActions NativeGameOperationSetInputActions::fromJson(const nlohmann::json& obj) {
    NativeGameOperationSetInputActions out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "inputActions") {
            if (val.is_array()) {
                out.inputActions = [&]() { std::vector<NativeGameInputAction> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameInputAction::fromJson(el)); } return v; }();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationSetInputActions::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["inputActions"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (inputActions)) { a.push_back((el).toJson()); } return a; }();
    }
    return obj;
}

NativeGameOperationSetTitle NativeGameOperationSetTitle::fromJson(const nlohmann::json& obj) {
    NativeGameOperationSetTitle out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "title") {
            if (val.is_string()) {
                out.title = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationSetTitle::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["title"] = nlohmann::json(title);
    }
    return obj;
}

NativeGameOperationReplaceDocument NativeGameOperationReplaceDocument::fromJson(const nlohmann::json& obj) {
    NativeGameOperationReplaceDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = NativeGame3dDocument::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameOperationReplaceDocument::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["document"] = (document).toJson();
    }
    return obj;
}

NativeGameOperation fromJson_NativeGameOperation(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "addScene") {
                return NativeGameOperationAddScene::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeScene") {
                return NativeGameOperationRemoveScene::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "addEntity") {
                return NativeGameOperationAddEntity::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "updateEntity") {
                return NativeGameOperationUpdateEntity::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeEntity") {
                return NativeGameOperationRemoveEntity::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "cloneEntity") {
                return NativeGameOperationCloneEntity::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "addPrefab") {
                return NativeGameOperationAddPrefab::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removePrefab") {
                return NativeGameOperationRemovePrefab::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setScript") {
                return NativeGameOperationSetScript::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeScript") {
                return NativeGameOperationRemoveScript::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setAsset") {
                return NativeGameOperationSetAsset::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeAsset") {
                return NativeGameOperationRemoveAsset::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setInputActions") {
                return NativeGameOperationSetInputActions::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setTitle") {
                return NativeGameOperationSetTitle::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "replaceDocument") {
                return NativeGameOperationReplaceDocument::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeGameOperation(const NativeGameOperation& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameOperationAddScene>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveScene>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationAddEntity>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationUpdateEntity>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveEntity>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationCloneEntity>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationAddPrefab>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemovePrefab>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetScript>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveScript>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetAsset>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveAsset>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetInputActions>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetTitle>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationReplaceDocument>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGameTransaction NativeGameTransaction::fromJson(const nlohmann::json& obj) {
    NativeGameTransaction out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "requestId") {
            if (val.is_string()) {
                out.requestId = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "expectedRevision") {
            if (val.is_number()) {
                out.expectedRevision = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "operations") {
            if (val.is_array()) {
                out.operations = [&]() { std::vector<NativeGameOperation> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameOperation(el)); } return v; }();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameTransaction::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["requestId"] = nlohmann::json(requestId);
    }
    if (!omittedFields_.test(1)) {
        obj["expectedRevision"] = nlohmann::json(expectedRevision);
    }
    if (!omittedFields_.test(2)) {
        obj["operations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (operations)) { a.push_back(toJson_NativeGameOperation(el)); } return a; }();
    }
    return obj;
}

NativeGame2dOperationSetAsset NativeGame2dOperationSetAsset::fromJson(const nlohmann::json& obj) {
    NativeGame2dOperationSetAsset out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "asset") {
            if (val.is_object()) {
                out.asset = NativeGame2dAsset::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dOperationSetAsset::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["asset"] = (asset).toJson();
    }
    return obj;
}

NativeGame2dOperationAddScene NativeGame2dOperationAddScene::fromJson(const nlohmann::json& obj) {
    NativeGame2dOperationAddScene out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scene") {
            if (val.is_object()) {
                out.scene = NativeGame2dScene::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dOperationAddScene::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["scene"] = (scene).toJson();
    }
    return obj;
}

NativeGame2dOperationAddEntity NativeGame2dOperationAddEntity::fromJson(const nlohmann::json& obj) {
    NativeGame2dOperationAddEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entity") {
            if (val.is_object()) {
                out.entity = NativeGame2dEntity::fromJson(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dOperationAddEntity::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["sceneId"] = nlohmann::json(sceneId);
    }
    if (!omittedFields_.test(2)) {
        obj["entity"] = (entity).toJson();
    }
    return obj;
}

NativeGame2dOperationUpdateEntity NativeGame2dOperationUpdateEntity::fromJson(const nlohmann::json& obj) {
    NativeGame2dOperationUpdateEntity out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entity") {
            if (val.is_object()) {
                out.entity = NativeGame2dEntity::fromJson(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dOperationUpdateEntity::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["sceneId"] = nlohmann::json(sceneId);
    }
    if (!omittedFields_.test(2)) {
        obj["entity"] = (entity).toJson();
    }
    return obj;
}

NativeGame2dOperationAddPrefab NativeGame2dOperationAddPrefab::fromJson(const nlohmann::json& obj) {
    NativeGame2dOperationAddPrefab out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "prefab") {
            if (val.is_object()) {
                out.prefab = NativeGame2dPrefab::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dOperationAddPrefab::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["prefab"] = (prefab).toJson();
    }
    return obj;
}

NativeGame2dOperationReplaceDocument NativeGame2dOperationReplaceDocument::fromJson(const nlohmann::json& obj) {
    NativeGame2dOperationReplaceDocument out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "document") {
            if (val.is_object()) {
                out.document = NativeGame2dDocument::fromJson(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dOperationReplaceDocument::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["document"] = (document).toJson();
    }
    return obj;
}

NativeGame2dOperation fromJson_NativeGame2dOperation(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setAsset") {
                return NativeGame2dOperationSetAsset::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeScene") {
                return NativeGameOperationRemoveScene::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeEntity") {
                return NativeGameOperationRemoveEntity::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "cloneEntity") {
                return NativeGameOperationCloneEntity::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removePrefab") {
                return NativeGameOperationRemovePrefab::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setScript") {
                return NativeGameOperationSetScript::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeScript") {
                return NativeGameOperationRemoveScript::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "removeAsset") {
                return NativeGameOperationRemoveAsset::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setInputActions") {
                return NativeGameOperationSetInputActions::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "setTitle") {
                return NativeGameOperationSetTitle::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "addScene") {
                return NativeGame2dOperationAddScene::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "addEntity") {
                return NativeGame2dOperationAddEntity::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "updateEntity") {
                return NativeGame2dOperationUpdateEntity::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "addPrefab") {
                return NativeGame2dOperationAddPrefab::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "replaceDocument") {
                return NativeGame2dOperationReplaceDocument::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeGame2dOperation(const NativeGame2dOperation& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGame2dOperationSetAsset>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveScene>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveEntity>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationCloneEntity>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemovePrefab>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetScript>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveScript>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationRemoveAsset>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetInputActions>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameOperationSetTitle>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dOperationAddScene>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dOperationAddEntity>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dOperationUpdateEntity>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dOperationAddPrefab>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dOperationReplaceDocument>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGame2dTransaction NativeGame2dTransaction::fromJson(const nlohmann::json& obj) {
    NativeGame2dTransaction out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "requestId") {
            if (val.is_string()) {
                out.requestId = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "expectedRevision") {
            if (val.is_number()) {
                out.expectedRevision = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "operations") {
            if (val.is_array()) {
                out.operations = [&]() { std::vector<NativeGame2dOperation> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGame2dOperation(el)); } return v; }();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame2dTransaction::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["requestId"] = nlohmann::json(requestId);
    }
    if (!omittedFields_.test(1)) {
        obj["expectedRevision"] = nlohmann::json(expectedRevision);
    }
    if (!omittedFields_.test(2)) {
        obj["operations"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (operations)) { a.push_back(toJson_NativeGame2dOperation(el)); } return a; }();
    }
    return obj;
}

NativeGameEventOption0 NativeGameEventOption0::fromJson(const nlohmann::json& obj) {
    NativeGameEventOption0 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "a") {
            if (val.is_string()) {
                out.a = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "b") {
            if (val.is_string()) {
                out.b = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sensor") {
            if (val.is_boolean()) {
                out.sensor = val.get<bool>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "phase") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameEventOption0Phase(val.get_ref<const std::string&>())) {
                    out.phase = *parsed;
                    out.omittedFields_.reset(3);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "normalX") {
            if (val.is_number()) {
                out.normalX = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "normalY") {
            if (val.is_number()) {
                out.normalY = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEventOption0::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["a"] = nlohmann::json(a);
    }
    if (!omittedFields_.test(1)) {
        obj["b"] = nlohmann::json(b);
    }
    if (!omittedFields_.test(2)) {
        obj["sensor"] = nlohmann::json(sensor);
    }
    if (!omittedFields_.test(3)) {
        obj["phase"] = nlohmann::json(std::string(toJsonString(phase)));
    }
    if (normalX.has_value()) {
        obj["normalX"] = nlohmann::json(*normalX);
    }
    if (normalY.has_value()) {
        obj["normalY"] = nlohmann::json(*normalY);
    }
    return obj;
}

NativeGameEventOption1 NativeGameEventOption1::fromJson(const nlohmann::json& obj) {
    NativeGameEventOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "data") {
            out.data = val;
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEventOption1::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["name"] = nlohmann::json(name);
    }
    if (data.has_value()) {
        obj["data"] = *data;
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    return obj;
}

NativeGameEventOption2 NativeGameEventOption2::fromJson(const nlohmann::json& obj) {
    NativeGameEventOption2 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEventOption2::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["entityId"] = nlohmann::json(entityId);
    }
    return obj;
}

NativeGameEventOption3 NativeGameEventOption3::fromJson(const nlohmann::json& obj) {
    NativeGameEventOption3 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameEventOption3::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["sceneId"] = nlohmann::json(sceneId);
    }
    return obj;
}

NativeGameEvent fromJson_NativeGameEvent(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "emit")) {
            return NativeGameEventOption1::fromJson(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "collected")) {
            return NativeGameEventOption2::fromJson(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "sceneEnter")) {
            return NativeGameEventOption3::fromJson(val);
        }
    }
    if (val.is_object()) { return NativeGameEventOption0::fromJson(val); }
    return val;
}

nlohmann::json toJson_NativeGameEvent(const NativeGameEvent& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameEventOption0>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameEventOption1>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameEventOption2>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeGameEventOption3>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativePresentationEventOption0 NativePresentationEventOption0::fromJson(const nlohmann::json& obj) {
    NativePresentationEventOption0 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "presentationType") {
            if (val.is_string()) {
                out.presentationType = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "emitter") {
            if (val.is_string()) {
                out.emitter = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativePresentationEventOption0::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["generation"] = nlohmann::json(generation);
    }
    if (!omittedFields_.test(1)) {
        obj["tick"] = nlohmann::json(tick);
    }
    if (!omittedFields_.test(2)) {
        obj["id"] = nlohmann::json(id);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(3)) {
        obj["presentationType"] = nlohmann::json(presentationType);
    }
    if (!omittedFields_.test(4)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (emitter.has_value()) {
        obj["emitter"] = nlohmann::json(*emitter);
    }
    if (count.has_value()) {
        obj["count"] = nlohmann::json(*count);
    }
    return obj;
}

NativePresentationEventOption1Position fromJson_NativePresentationEventOption1Position(const nlohmann::json& val) {
    if ((val.is_array() && val.size() == 3)) { return std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()}; }
    if (val.is_object()) { return NativeGame2dVector::fromJson(val); }
    return val;
}

nlohmann::json toJson_NativePresentationEventOption1Position(const NativePresentationEventOption1Position& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, std::array<double, 3>>) {
            return [&]() { const auto& tup = (item); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
        }
        else if constexpr (std::is_same_v<T, NativeGame2dVector>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativePresentationEventOption1 NativePresentationEventOption1::fromJson(const nlohmann::json& obj) {
    NativePresentationEventOption1 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "presentationType") {
            if (val.is_string()) {
                out.presentationType = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "volume") {
            if (val.is_number()) {
                out.volume = val.get<double>();
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "loop") {
            if (val.is_boolean()) {
                out.loop = val.get<bool>();
                out.omittedFields_.reset(7);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "bus") {
            if (val.is_string()) {
                out.bus = val.get<std::string>();
                out.omittedFields_.reset(8);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "music") {
            if (val.is_boolean()) {
                out.music = val.get<bool>();
                out.omittedFields_.reset(9);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "position") {
            out.position = fromJson_NativePresentationEventOption1Position(val);
        }
        else if (key == "startTick") {
            if (val.is_number()) {
                out.startTick = detail::toInt64(val);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativePresentationEventOption1::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["generation"] = nlohmann::json(generation);
    }
    if (!omittedFields_.test(1)) {
        obj["tick"] = nlohmann::json(tick);
    }
    if (!omittedFields_.test(2)) {
        obj["id"] = nlohmann::json(id);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(3)) {
        obj["presentationType"] = nlohmann::json(presentationType);
    }
    if (!omittedFields_.test(4)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(5)) {
        obj["assetId"] = nlohmann::json(assetId);
    }
    if (!omittedFields_.test(6)) {
        obj["volume"] = nlohmann::json(volume);
    }
    if (!omittedFields_.test(7)) {
        obj["loop"] = nlohmann::json(loop);
    }
    if (!omittedFields_.test(8)) {
        obj["bus"] = nlohmann::json(bus);
    }
    if (!omittedFields_.test(9)) {
        obj["music"] = nlohmann::json(music);
    }
    if (position.has_value()) {
        obj["position"] = toJson_NativePresentationEventOption1Position(*position);
    }
    if (startTick.has_value()) {
        obj["startTick"] = nlohmann::json(*startTick);
    }
    return obj;
}

NativePresentationEventOption2 NativePresentationEventOption2::fromJson(const nlohmann::json& obj) {
    NativePresentationEventOption2 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "presentationType") {
            if (val.is_string()) {
                out.presentationType = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "voiceId") {
            if (val.is_string()) {
                out.voiceId = val.get<std::string>();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativePresentationEventOption2::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["generation"] = nlohmann::json(generation);
    }
    if (!omittedFields_.test(1)) {
        obj["tick"] = nlohmann::json(tick);
    }
    if (!omittedFields_.test(2)) {
        obj["id"] = nlohmann::json(id);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(3)) {
        obj["presentationType"] = nlohmann::json(presentationType);
    }
    if (!omittedFields_.test(4)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(5)) {
        obj["voiceId"] = nlohmann::json(voiceId);
    }
    return obj;
}

NativePresentationEventOption3 NativePresentationEventOption3::fromJson(const nlohmann::json& obj) {
    NativePresentationEventOption3 out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "presentationType") {
            if (val.is_string()) {
                out.presentationType = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "count") {
            if (val.is_number()) {
                out.count = detail::toInt64(val);
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "position") {
            out.position = fromJson_NativePresentationEventOption1Position(val);
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativePresentationEventOption3::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["generation"] = nlohmann::json(generation);
    }
    if (!omittedFields_.test(1)) {
        obj["tick"] = nlohmann::json(tick);
    }
    if (!omittedFields_.test(2)) {
        obj["id"] = nlohmann::json(id);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (!omittedFields_.test(3)) {
        obj["presentationType"] = nlohmann::json(presentationType);
    }
    if (!omittedFields_.test(4)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(5)) {
        obj["count"] = nlohmann::json(count);
    }
    if (position.has_value()) {
        obj["position"] = toJson_NativePresentationEventOption1Position(*position);
    }
    return obj;
}

NativePresentationEvent fromJson_NativePresentationEvent(const nlohmann::json& val) {
    if (val.is_object()) {
        if ((val.contains("presentationType") && val.at("presentationType").is_string() && val.at("presentationType").get_ref<const std::string&>() == "emitter") && (val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "particles")) {
            return NativePresentationEventOption0::fromJson(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("presentationType") && val.at("presentationType").is_string() && val.at("presentationType").get_ref<const std::string&>() == "audio") && (val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "play")) {
            return NativePresentationEventOption1::fromJson(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("presentationType") && val.at("presentationType").is_string() && val.at("presentationType").get_ref<const std::string&>() == "audio") && (val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "stop")) {
            return NativePresentationEventOption2::fromJson(val);
        }
    }
    if (val.is_object()) {
        if ((val.contains("presentationType") && val.at("presentationType").is_string() && val.at("presentationType").get_ref<const std::string&>() == "particles") && (val.contains("kind") && val.at("kind").is_string() && val.at("kind").get_ref<const std::string&>() == "emit")) {
            return NativePresentationEventOption3::fromJson(val);
        }
    }
    return val;
}

nlohmann::json toJson_NativePresentationEvent(const NativePresentationEvent& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativePresentationEventOption0>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativePresentationEventOption1>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativePresentationEventOption2>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativePresentationEventOption3>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeSaveRequestSave NativeSaveRequestSave::fromJson(const nlohmann::json& obj) {
    NativeSaveRequestSave out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scope") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeSaveScope(val.get_ref<const std::string&>())) {
                    out.scope = *parsed;
                    out.omittedFields_.reset(1);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "slot") {
            if (val.is_string()) {
                out.slot = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "data") {
            if (val.is_object()) {
                out.data = [&]() { std::map<std::string, nlohmann::json> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv); } return m; }();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sequence") {
            if (val.is_number()) {
                out.sequence = detail::toInt64(val);
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeSaveRequestSave::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["scope"] = nlohmann::json(std::string(toJsonString(scope)));
    }
    if (!omittedFields_.test(2)) {
        obj["slot"] = nlohmann::json(slot);
    }
    if (!omittedFields_.test(3)) {
        obj["data"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (data)) { o[mk] = mv; } return o; }();
    }
    if (!omittedFields_.test(4)) {
        obj["generation"] = nlohmann::json(generation);
    }
    if (!omittedFields_.test(5)) {
        obj["tick"] = nlohmann::json(tick);
    }
    if (!omittedFields_.test(6)) {
        obj["sequence"] = nlohmann::json(sequence);
    }
    return obj;
}

NativeSaveRequestLoad NativeSaveRequestLoad::fromJson(const nlohmann::json& obj) {
    NativeSaveRequestLoad out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "scope") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeSaveScope(val.get_ref<const std::string&>())) {
                    out.scope = *parsed;
                    out.omittedFields_.reset(1);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "slot") {
            if (val.is_string()) {
                out.slot = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sequence") {
            if (val.is_number()) {
                out.sequence = detail::toInt64(val);
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeSaveRequestLoad::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["scope"] = nlohmann::json(std::string(toJsonString(scope)));
    }
    if (!omittedFields_.test(2)) {
        obj["slot"] = nlohmann::json(slot);
    }
    if (!omittedFields_.test(3)) {
        obj["generation"] = nlohmann::json(generation);
    }
    if (!omittedFields_.test(4)) {
        obj["tick"] = nlohmann::json(tick);
    }
    if (!omittedFields_.test(5)) {
        obj["sequence"] = nlohmann::json(sequence);
    }
    return obj;
}

NativeSaveRequest fromJson_NativeSaveRequest(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "save") {
                return NativeSaveRequestSave::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "load") {
                return NativeSaveRequestLoad::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeSaveRequest(const NativeSaveRequest& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeSaveRequestSave>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeSaveRequestLoad>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeFrame2DQueryResultsItem NativeFrame2DQueryResultsItem::fromJson(const nlohmann::json& obj) {
    NativeFrame2DQueryResultsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "queryId") {
            if (val.is_string()) {
                out.queryId = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "ownerId") {
            if (val.is_string()) {
                out.ownerId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "hit") {
            if (val.is_boolean()) {
                out.hit = val.get<bool>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "fraction") {
            if (val.is_number()) {
                out.fraction = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "position") {
            out.position = fromJson_NativePresentationEventOption1Position(val);
        }
        else if (key == "normal") {
            if ((val.is_array() && val.size() == 3)) {
                out.normal = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeFrame2DQueryResultsItem::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["queryId"] = nlohmann::json(queryId);
    }
    if (!omittedFields_.test(1)) {
        obj["ownerId"] = nlohmann::json(ownerId);
    }
    if (!omittedFields_.test(2)) {
        obj["hit"] = nlohmann::json(hit);
    }
    if (entityId.has_value()) {
        obj["entityId"] = nlohmann::json(*entityId);
    }
    if (fraction.has_value()) {
        obj["fraction"] = nlohmann::json(*fraction);
    }
    if (position.has_value()) {
        obj["position"] = toJson_NativePresentationEventOption1Position(*position);
    }
    if (normal.has_value()) {
        obj["normal"] = [&]() { const auto& tup = (*normal); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    return obj;
}

NativeFrame2DLogsItem NativeFrame2DLogsItem::fromJson(const nlohmann::json& obj) {
    NativeFrame2DLogsItem out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "behaviorId") {
            if (val.is_string()) {
                out.behaviorId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "message") {
            if (val.is_string()) {
                out.message = val.get<std::string>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeFrame2DLogsItem::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["entityId"] = nlohmann::json(entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["behaviorId"] = nlohmann::json(behaviorId);
    }
    if (!omittedFields_.test(2)) {
        obj["tick"] = nlohmann::json(tick);
    }
    if (!omittedFields_.test(3)) {
        obj["message"] = nlohmann::json(message);
    }
    return obj;
}

NativeFrameEntity2DTouching NativeFrameEntity2DTouching::fromJson(const nlohmann::json& obj) {
    NativeFrameEntity2DTouching out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "up") {
            if (val.is_boolean()) {
                out.up = val.get<bool>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "down") {
            if (val.is_boolean()) {
                out.down = val.get<bool>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "left") {
            if (val.is_boolean()) {
                out.left = val.get<bool>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "right") {
            if (val.is_boolean()) {
                out.right = val.get<bool>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeFrameEntity2DTouching::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["up"] = nlohmann::json(up);
    }
    if (!omittedFields_.test(1)) {
        obj["down"] = nlohmann::json(down);
    }
    if (!omittedFields_.test(2)) {
        obj["left"] = nlohmann::json(left);
    }
    if (!omittedFields_.test(3)) {
        obj["right"] = nlohmann::json(right);
    }
    return obj;
}

NativeFrameEntity2D NativeFrameEntity2D::fromJson(const nlohmann::json& obj) {
    NativeFrameEntity2D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "parentId") {
            if (val.is_string()) {
                out.parentId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "prefabId") {
            if (val.is_string()) {
                out.prefabId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "prefabOverrides") {
            if (val.is_array()) {
                out.prefabOverrides = [&]() { std::vector<NativeGame2dPrefabOverride> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dPrefabOverride::fromJson(el)); } return v; }();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "transform") {
            if (val.is_object()) {
                out.transform = NativeGame2dTransform::fromJson(val);
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "body2d") {
            if (val.is_object()) {
                out.body2d = NativeGame2dEntityBody2d::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "collider2d") {
            if (val.is_object()) {
                out.collider2d = NativeGame2dEntityCollider2d::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sprite") {
            if (val.is_object()) {
                out.sprite = NativeGame2dEntitySprite::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "animator") {
            if (val.is_object()) {
                out.animator = NativeGame2dEntityAnimator::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "tilemap") {
            if (val.is_object()) {
                out.tilemap = NativeGame2dEntityTilemap::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "camera2d") {
            if (val.is_object()) {
                out.camera2d = NativeGame2dEntityCamera2d::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "light2d") {
            if (val.is_object()) {
                out.light2d = NativeGame2dEntityLight2d::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "gameplay") {
            if (val.is_object()) {
                out.gameplay = NativeGameGameplay::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, nlohmann::json> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv); } return m; }();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assetIds") {
            if (val.is_array()) {
                out.assetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "behaviors") {
            if (val.is_array()) {
                out.behaviors = [&]() { std::vector<NativeGameBehavior> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameBehavior::fromJson(el)); } return v; }();
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "grounded") {
            if (val.is_boolean()) {
                out.grounded = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "runtimeAge") {
            if (val.is_number()) {
                out.runtimeAge = detail::toInt64(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "spawnTick") {
            if (val.is_number()) {
                out.spawnTick = detail::toInt64(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "velocity") {
            if (val.is_object()) {
                out.velocity = NativeGame2dVector::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "touching") {
            if (val.is_object()) {
                out.touching = NativeFrameEntity2DTouching::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "animation") {
            if (val.is_string()) {
                out.animation = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "animationTick") {
            if (val.is_number()) {
                out.animationTick = detail::toInt64(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "visualOverride") {
            if (val.is_object()) {
                out.visualOverride = NativeGame2dVisualOverride::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeFrameEntity2D::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["name"] = nlohmann::json(name);
    }
    if (parentId.has_value()) {
        obj["parentId"] = nlohmann::json(*parentId);
    }
    if (prefabId.has_value()) {
        obj["prefabId"] = nlohmann::json(*prefabId);
    }
    if (!omittedFields_.test(2)) {
        obj["prefabOverrides"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (prefabOverrides)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(3)) {
        obj["transform"] = (transform).toJson();
    }
    if (body2d.has_value()) {
        obj["body2d"] = (*body2d).toJson();
    }
    if (collider2d.has_value()) {
        obj["collider2d"] = (*collider2d).toJson();
    }
    if (sprite.has_value()) {
        obj["sprite"] = (*sprite).toJson();
    }
    if (animator.has_value()) {
        obj["animator"] = (*animator).toJson();
    }
    if (tilemap.has_value()) {
        obj["tilemap"] = (*tilemap).toJson();
    }
    if (camera2d.has_value()) {
        obj["camera2d"] = (*camera2d).toJson();
    }
    if (light2d.has_value()) {
        obj["light2d"] = (*light2d).toJson();
    }
    if (gameplay.has_value()) {
        obj["gameplay"] = (*gameplay).toJson();
    }
    if (!omittedFields_.test(4)) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (props)) { o[mk] = mv; } return o; }();
    }
    if (!omittedFields_.test(5)) {
        obj["assetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (assetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!omittedFields_.test(6)) {
        obj["behaviors"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (behaviors)) { a.push_back((el).toJson()); } return a; }();
    }
    if (grounded.has_value()) {
        obj["grounded"] = nlohmann::json(*grounded);
    }
    if (runtimeAge.has_value()) {
        obj["runtimeAge"] = nlohmann::json(*runtimeAge);
    }
    if (spawnTick.has_value()) {
        obj["spawnTick"] = nlohmann::json(*spawnTick);
    }
    if (velocity.has_value()) {
        obj["velocity"] = (*velocity).toJson();
    }
    if (touching.has_value()) {
        obj["touching"] = (*touching).toJson();
    }
    if (animation.has_value()) {
        obj["animation"] = nlohmann::json(*animation);
    }
    if (animationTick.has_value()) {
        obj["animationTick"] = nlohmann::json(*animationTick);
    }
    if (visualOverride.has_value()) {
        obj["visualOverride"] = (*visualOverride).toJson();
    }
    return obj;
}

NativeFrame2DCamera NativeFrame2DCamera::fromJson(const nlohmann::json& obj) {
    NativeFrame2DCamera out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "zoom") {
            if (val.is_number()) {
                out.zoom = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "width") {
            if (val.is_number()) {
                out.width = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "height") {
            if (val.is_number()) {
                out.height = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "x") {
            if (val.is_number()) {
                out.x = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "y") {
            if (val.is_number()) {
                out.y = val.get<double>();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeFrame2DCamera::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["zoom"] = nlohmann::json(zoom);
    }
    if (!omittedFields_.test(1)) {
        obj["width"] = nlohmann::json(width);
    }
    if (!omittedFields_.test(2)) {
        obj["height"] = nlohmann::json(height);
    }
    if (!omittedFields_.test(3)) {
        obj["x"] = nlohmann::json(x);
    }
    if (!omittedFields_.test(4)) {
        obj["y"] = nlohmann::json(y);
    }
    return obj;
}

NativeFrame2DLightingOption1 NativeFrame2DLightingOption1::fromJson(const nlohmann::json& obj) {
    NativeFrame2DLightingOption1 out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        out.extras[key] = val;
    }
    return out;
}

nlohmann::json NativeFrame2DLightingOption1::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    return obj;
}

NativeFrame2DLighting fromJson_NativeFrame2DLighting(const nlohmann::json& val) {
    if (val.is_object()) { return NativeGame2dSceneLighting::fromJson(val); }
    if (val.is_object()) { return NativeFrame2DLightingOption1::fromJson(val); }
    return val;
}

nlohmann::json toJson_NativeFrame2DLighting(const NativeFrame2DLighting& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGame2dSceneLighting>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeFrame2DLightingOption1>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeFrame2D NativeFrame2D::fromJson(const nlohmann::json& obj) {
    NativeFrame2D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "events") {
            if (val.is_array()) {
                out.events = [&]() { std::vector<NativeGameEvent> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameEvent(el)); } return v; }();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "presentationEvents") {
            if (val.is_array()) {
                out.presentationEvents = [&]() { std::vector<NativePresentationEvent> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativePresentationEvent(el)); } return v; }();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "hostRequests") {
            if (val.is_array()) {
                out.hostRequests = [&]() { std::vector<NativeSaveRequest> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeSaveRequest(el)); } return v; }();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "queryResults") {
            if (val.is_array()) {
                out.queryResults = [&]() { std::vector<NativeFrame2DQueryResultsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeFrame2DQueryResultsItem::fromJson(el)); } return v; }();
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "music") {
            if (val.is_array()) {
                out.music = [&]() { std::vector<NativePresentationEvent> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativePresentationEvent(el)); } return v; }();
                out.omittedFields_.reset(7);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "score") {
            if (val.is_number()) {
                out.score = val.get<double>();
                out.omittedFields_.reset(8);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "health") {
            if (val.is_number()) {
                out.health = val.get<double>();
                out.omittedFields_.reset(9);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "logs") {
            if (val.is_array()) {
                out.logs = [&]() { std::vector<NativeFrame2DLogsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeFrame2DLogsItem::fromJson(el)); } return v; }();
                out.omittedFields_.reset(10);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "hud") {
            if (val.is_array()) {
                out.hud = [&]() { std::vector<NativeGameHudWidget> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameHudWidget(el)); } return v; }();
                out.omittedFields_.reset(11);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "dimension") {
            if (val.is_string()) {
                out.dimension = val.get<std::string>();
                out.omittedFields_.reset(12);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "authoredOrder") {
            if (val.is_object()) {
                out.authoredOrder = [&]() { std::map<std::string, int64_t> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, detail::toInt64(mv)); } return m; }();
                out.omittedFields_.reset(13);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "worldTransforms") {
            if (val.is_object()) {
                out.worldTransforms = [&]() { std::map<std::string, NativeGame2dTransform> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, NativeGame2dTransform::fromJson(mv)); } return m; }();
                out.omittedFields_.reset(14);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entities") {
            if (val.is_array()) {
                out.entities = [&]() { std::vector<NativeFrameEntity2D> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeFrameEntity2D::fromJson(el)); } return v; }();
                out.omittedFields_.reset(15);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "camera") {
            if (val.is_object()) {
                out.camera = NativeFrame2DCamera::fromJson(val);
                out.omittedFields_.reset(16);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "lighting") {
            out.lighting = fromJson_NativeFrame2DLighting(val);
            out.omittedFields_.reset(17);
        }
        else if (key == "backgrounds") {
            if (val.is_array()) {
                out.backgrounds = [&]() { std::vector<NativeGame2dSceneBackgroundsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dSceneBackgroundsItem::fromJson(el)); } return v; }();
                out.omittedFields_.reset(18);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeFrame2D::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["tick"] = nlohmann::json(tick);
    }
    if (!omittedFields_.test(1)) {
        obj["generation"] = nlohmann::json(generation);
    }
    if (!omittedFields_.test(2)) {
        obj["sceneId"] = nlohmann::json(sceneId);
    }
    if (!omittedFields_.test(3)) {
        obj["events"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (events)) { a.push_back(toJson_NativeGameEvent(el)); } return a; }();
    }
    if (!omittedFields_.test(4)) {
        obj["presentationEvents"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (presentationEvents)) { a.push_back(toJson_NativePresentationEvent(el)); } return a; }();
    }
    if (!omittedFields_.test(5)) {
        obj["hostRequests"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (hostRequests)) { a.push_back(toJson_NativeSaveRequest(el)); } return a; }();
    }
    if (!omittedFields_.test(6)) {
        obj["queryResults"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (queryResults)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(7)) {
        obj["music"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (music)) { a.push_back(toJson_NativePresentationEvent(el)); } return a; }();
    }
    if (!omittedFields_.test(8)) {
        obj["score"] = nlohmann::json(score);
    }
    if (!omittedFields_.test(9)) {
        obj["health"] = nlohmann::json(health);
    }
    if (!omittedFields_.test(10)) {
        obj["logs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (logs)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(11)) {
        obj["hud"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (hud)) { a.push_back(toJson_NativeGameHudWidget(el)); } return a; }();
    }
    if (!omittedFields_.test(12)) {
        obj["dimension"] = nlohmann::json(dimension);
    }
    if (!omittedFields_.test(13)) {
        obj["authoredOrder"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (authoredOrder)) { o[mk] = nlohmann::json(mv); } return o; }();
    }
    if (!omittedFields_.test(14)) {
        obj["worldTransforms"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (worldTransforms)) { o[mk] = (mv).toJson(); } return o; }();
    }
    if (!omittedFields_.test(15)) {
        obj["entities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (entities)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(16)) {
        obj["camera"] = (camera).toJson();
    }
    if (!omittedFields_.test(17)) {
        obj["lighting"] = toJson_NativeFrame2DLighting(lighting);
    }
    if (!omittedFields_.test(18)) {
        obj["backgrounds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (backgrounds)) { a.push_back((el).toJson()); } return a; }();
    }
    return obj;
}

NativeGameUiFrameInsets NativeGameUiFrameInsets::fromJson(const nlohmann::json& obj) {
    NativeGameUiFrameInsets out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "top") {
            if (val.is_number()) {
                out.top = val.get<double>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "right") {
            if (val.is_number()) {
                out.right = val.get<double>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "bottom") {
            if (val.is_number()) {
                out.bottom = val.get<double>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "left") {
            if (val.is_number()) {
                out.left = val.get<double>();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameUiFrameInsets::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["top"] = nlohmann::json(top);
    }
    if (!omittedFields_.test(1)) {
        obj["right"] = nlohmann::json(right);
    }
    if (!omittedFields_.test(2)) {
        obj["bottom"] = nlohmann::json(bottom);
    }
    if (!omittedFields_.test(3)) {
        obj["left"] = nlohmann::json(left);
    }
    return obj;
}

NativeGameUiFrame NativeGameUiFrame::fromJson(const nlohmann::json& obj) {
    NativeGameUiFrame out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "safeArea") {
            if (val.is_boolean()) {
                out.safeArea = val.get<bool>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "focusNavigation") {
            if (val.is_boolean()) {
                out.focusNavigation = val.get<bool>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "nodes") {
            if (val.is_array()) {
                out.nodes = [&]() { std::vector<NativeGameUiTreeNodesItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameUiTreeNodesItem(el)); } return v; }();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "focusId") {
            if (val.is_string()) {
                out.focusId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "insets") {
            if (val.is_object()) {
                out.insets = NativeGameUiFrameInsets::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameUiFrame::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["safeArea"] = nlohmann::json(safeArea);
    }
    if (!omittedFields_.test(1)) {
        obj["focusNavigation"] = nlohmann::json(focusNavigation);
    }
    if (!omittedFields_.test(2)) {
        obj["nodes"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (nodes)) { a.push_back(toJson_NativeGameUiTreeNodesItem(el)); } return a; }();
    }
    if (focusId.has_value()) {
        obj["focusId"] = nlohmann::json(*focusId);
    }
    if (insets.has_value()) {
        obj["insets"] = (*insets).toJson();
    }
    return obj;
}

NativeGameParticleSample NativeGameParticleSample::fromJson(const nlohmann::json& obj) {
    NativeGameParticleSample out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "entityId") {
            if (val.is_string()) {
                out.entityId = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "emitterId") {
            if (val.is_string()) {
                out.emitterId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "position") {
            if ((val.is_array() && val.size() == 3)) {
                out.position = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "velocity") {
            if ((val.is_array() && val.size() == 3)) {
                out.velocity = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "color") {
            if ((val.is_array() && val.size() == 3)) {
                out.color = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "opacity") {
            if (val.is_number()) {
                out.opacity = val.get<double>();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "life") {
            if (val.is_number()) {
                out.life = val.get<double>();
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "size") {
            if (val.is_number()) {
                out.size = val.get<double>();
                out.omittedFields_.reset(7);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "rotation") {
            if (val.is_number()) {
                out.rotation = val.get<double>();
                out.omittedFields_.reset(8);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "age") {
            if (val.is_number()) {
                out.age = val.get<double>();
                out.omittedFields_.reset(9);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "lifetime") {
            if (val.is_number()) {
                out.lifetime = val.get<double>();
                out.omittedFields_.reset(10);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "render") {
            out.render = fromJson_NativeGameParticleRender(val);
            out.omittedFields_.reset(11);
        }
        else if (key == "blend") {
            if (val.is_string()) {
                if (const auto parsed = fromJsonString_NativeGameParticleSampleBlend(val.get_ref<const std::string&>())) {
                    out.blend = *parsed;
                    out.omittedFields_.reset(12);
                } else {
                    out.extras[key] = val;
                }
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "unlit") {
            if (val.is_boolean()) {
                out.unlit = val.get<bool>();
                out.omittedFields_.reset(13);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "softness") {
            if (val.is_number()) {
                out.softness = val.get<double>();
                out.omittedFields_.reset(14);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGameParticleSample::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["entityId"] = nlohmann::json(entityId);
    }
    if (!omittedFields_.test(1)) {
        obj["emitterId"] = nlohmann::json(emitterId);
    }
    if (!omittedFields_.test(2)) {
        obj["position"] = [&]() { const auto& tup = (position); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!omittedFields_.test(3)) {
        obj["velocity"] = [&]() { const auto& tup = (velocity); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!omittedFields_.test(4)) {
        obj["color"] = [&]() { const auto& tup = (color); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (!omittedFields_.test(5)) {
        obj["opacity"] = nlohmann::json(opacity);
    }
    if (!omittedFields_.test(6)) {
        obj["life"] = nlohmann::json(life);
    }
    if (!omittedFields_.test(7)) {
        obj["size"] = nlohmann::json(size);
    }
    if (!omittedFields_.test(8)) {
        obj["rotation"] = nlohmann::json(rotation);
    }
    if (!omittedFields_.test(9)) {
        obj["age"] = nlohmann::json(age);
    }
    if (!omittedFields_.test(10)) {
        obj["lifetime"] = nlohmann::json(lifetime);
    }
    if (!omittedFields_.test(11)) {
        obj["render"] = toJson_NativeGameParticleRender(render);
    }
    if (!omittedFields_.test(12)) {
        obj["blend"] = nlohmann::json(std::string(toJsonString(blend)));
    }
    if (!omittedFields_.test(13)) {
        obj["unlit"] = nlohmann::json(unlit);
    }
    if (!omittedFields_.test(14)) {
        obj["softness"] = nlohmann::json(softness);
    }
    return obj;
}

NativeFrameEntity3DVisualModel NativeFrameEntity3DVisualModel::fromJson(const nlohmann::json& obj) {
    NativeFrameEntity3DVisualModel out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "kind") {
            if (val.is_string()) {
                out.kind = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assetId") {
            if (val.is_string()) {
                out.assetId = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "cameraRelative") {
            if (val.is_boolean()) {
                out.cameraRelative = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "castShadow") {
            if (val.is_boolean()) {
                out.castShadow = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "receiveShadow") {
            if (val.is_boolean()) {
                out.receiveShadow = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "animation") {
            if (val.is_number()) {
                out.animation = detail::toInt64(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "animationTime") {
            if (val.is_number()) {
                out.animationTime = val.get<double>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "animationLoop") {
            if (val.is_boolean()) {
                out.animationLoop = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeFrameEntity3DVisualModel::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["kind"] = nlohmann::json(kind);
    }
    if (!omittedFields_.test(1)) {
        obj["assetId"] = nlohmann::json(assetId);
    }
    if (cameraRelative.has_value()) {
        obj["cameraRelative"] = nlohmann::json(*cameraRelative);
    }
    if (castShadow.has_value()) {
        obj["castShadow"] = nlohmann::json(*castShadow);
    }
    if (receiveShadow.has_value()) {
        obj["receiveShadow"] = nlohmann::json(*receiveShadow);
    }
    if (animation.has_value()) {
        obj["animation"] = nlohmann::json(*animation);
    }
    if (animationTime.has_value()) {
        obj["animationTime"] = nlohmann::json(*animationTime);
    }
    if (animationLoop.has_value()) {
        obj["animationLoop"] = nlohmann::json(*animationLoop);
    }
    return obj;
}

NativeFrameEntity3DVisual fromJson_NativeFrameEntity3DVisual(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("kind");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "primitive") {
                return NativeGameVisualPrimitive::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "model") {
                return NativeFrameEntity3DVisualModel::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeFrameEntity3DVisual(const NativeFrameEntity3DVisual& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameVisualPrimitive>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeFrameEntity3DVisualModel>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeGame3dVisualOverride NativeGame3dVisualOverride::fromJson(const nlohmann::json& obj) {
    NativeGame3dVisualOverride out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "rotation") {
            if ((val.is_array() && val.size() == 4)) {
                out.rotation = std::array<double, 4>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>(), val.at(3).get<double>()};
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeGame3dVisualOverride::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["rotation"] = [&]() { const auto& tup = (rotation); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); a.push_back(nlohmann::json(std::get<3>(tup))); return a; }();
    }
    return obj;
}

NativeFrameEntity3D NativeFrameEntity3D::fromJson(const nlohmann::json& obj) {
    NativeFrameEntity3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "id") {
            if (val.is_string()) {
                out.id = val.get<std::string>();
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "name") {
            if (val.is_string()) {
                out.name = val.get<std::string>();
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "parentId") {
            if (val.is_string()) {
                out.parentId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "prefabId") {
            if (val.is_string()) {
                out.prefabId = val.get<std::string>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "prefabOverrides") {
            if (val.is_array()) {
                out.prefabOverrides = [&]() { std::vector<NativeGamePrefabOverride> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGamePrefabOverride::fromJson(el)); } return v; }();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "body") {
            if (val.is_object()) {
                out.body = NativeGameBody::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "collider") {
            out.collider = fromJson_NativeGameCollider(val);
        }
        else if (key == "character") {
            if (val.is_object()) {
                out.character = NativeGameCharacter::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "gameplay") {
            if (val.is_object()) {
                out.gameplay = NativeGameGameplay::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "visual") {
            out.visual = fromJson_NativeFrameEntity3DVisual(val);
        }
        else if (key == "camera3d") {
            if (val.is_object()) {
                out.camera3d = NativeGameCamera3D::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "animator3d") {
            if (val.is_object()) {
                out.animator3d = NativeGameAnimator3D::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "light3d") {
            out.light3d = fromJson_NativeGameLight3D(val);
        }
        else if (key == "decal3d") {
            if (val.is_object()) {
                out.decal3d = NativeGameDecal3D::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "particles") {
            if (val.is_object()) {
                out.particles = NativeGameParticles::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "transform") {
            if (val.is_object()) {
                out.transform = NativeGameTransform::fromJson(val);
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "props") {
            if (val.is_object()) {
                out.props = [&]() { std::map<std::string, nlohmann::json> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, mv); } return m; }();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "assetIds") {
            if (val.is_array()) {
                out.assetIds = [&]() { std::vector<std::string> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(el.get<std::string>()); } return v; }();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "behaviors") {
            if (val.is_array()) {
                out.behaviors = [&]() { std::vector<NativeGameBehavior> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameBehavior::fromJson(el)); } return v; }();
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "grounded") {
            if (val.is_boolean()) {
                out.grounded = val.get<bool>();
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "runtimeAge") {
            if (val.is_number()) {
                out.runtimeAge = detail::toInt64(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "spawnTick") {
            if (val.is_number()) {
                out.spawnTick = detail::toInt64(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "velocity") {
            if ((val.is_array() && val.size() == 3)) {
                out.velocity = std::array<double, 3>{val.at(0).get<double>(), val.at(1).get<double>(), val.at(2).get<double>()};
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "visualOverride") {
            if (val.is_object()) {
                out.visualOverride = NativeGame3dVisualOverride::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeFrameEntity3D::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["id"] = nlohmann::json(id);
    }
    if (!omittedFields_.test(1)) {
        obj["name"] = nlohmann::json(name);
    }
    if (parentId.has_value()) {
        obj["parentId"] = nlohmann::json(*parentId);
    }
    if (prefabId.has_value()) {
        obj["prefabId"] = nlohmann::json(*prefabId);
    }
    if (!omittedFields_.test(2)) {
        obj["prefabOverrides"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (prefabOverrides)) { a.push_back((el).toJson()); } return a; }();
    }
    if (body.has_value()) {
        obj["body"] = (*body).toJson();
    }
    if (collider.has_value()) {
        obj["collider"] = toJson_NativeGameCollider(*collider);
    }
    if (character.has_value()) {
        obj["character"] = (*character).toJson();
    }
    if (gameplay.has_value()) {
        obj["gameplay"] = (*gameplay).toJson();
    }
    if (visual.has_value()) {
        obj["visual"] = toJson_NativeFrameEntity3DVisual(*visual);
    }
    if (camera3d.has_value()) {
        obj["camera3d"] = (*camera3d).toJson();
    }
    if (animator3d.has_value()) {
        obj["animator3d"] = (*animator3d).toJson();
    }
    if (light3d.has_value()) {
        obj["light3d"] = toJson_NativeGameLight3D(*light3d);
    }
    if (decal3d.has_value()) {
        obj["decal3d"] = (*decal3d).toJson();
    }
    if (particles.has_value()) {
        obj["particles"] = (*particles).toJson();
    }
    if (!omittedFields_.test(3)) {
        obj["transform"] = (transform).toJson();
    }
    if (!omittedFields_.test(4)) {
        obj["props"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (props)) { o[mk] = mv; } return o; }();
    }
    if (!omittedFields_.test(5)) {
        obj["assetIds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (assetIds)) { a.push_back(nlohmann::json(el)); } return a; }();
    }
    if (!omittedFields_.test(6)) {
        obj["behaviors"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (behaviors)) { a.push_back((el).toJson()); } return a; }();
    }
    if (grounded.has_value()) {
        obj["grounded"] = nlohmann::json(*grounded);
    }
    if (runtimeAge.has_value()) {
        obj["runtimeAge"] = nlohmann::json(*runtimeAge);
    }
    if (spawnTick.has_value()) {
        obj["spawnTick"] = nlohmann::json(*spawnTick);
    }
    if (velocity.has_value()) {
        obj["velocity"] = [&]() { const auto& tup = (*velocity); nlohmann::json a = nlohmann::json::array(); a.push_back(nlohmann::json(std::get<0>(tup))); a.push_back(nlohmann::json(std::get<1>(tup))); a.push_back(nlohmann::json(std::get<2>(tup))); return a; }();
    }
    if (visualOverride.has_value()) {
        obj["visualOverride"] = (*visualOverride).toJson();
    }
    return obj;
}

NativeFrame3DCameraOption1 NativeFrame3DCameraOption1::fromJson(const nlohmann::json& obj) {
    NativeFrame3DCameraOption1 out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        out.extras[key] = val;
    }
    return out;
}

nlohmann::json NativeFrame3DCameraOption1::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    return obj;
}

NativeFrame3DCamera fromJson_NativeFrame3DCamera(const nlohmann::json& val) {
    if (val.is_object()) { return NativeGameFixedCamera::fromJson(val); }
    if (val.is_object()) { return NativeFrame3DCameraOption1::fromJson(val); }
    return val;
}

nlohmann::json toJson_NativeFrame3DCamera(const NativeFrame3DCamera& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeGameFixedCamera>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeFrame3DCameraOption1>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

NativeFrame3DLighting NativeFrame3DLighting::fromJson(const nlohmann::json& obj) {
    NativeFrame3DLighting out;
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        out.extras[key] = val;
    }
    return out;
}

nlohmann::json NativeFrame3DLighting::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    return obj;
}

NativeFrame3D NativeFrame3D::fromJson(const nlohmann::json& obj) {
    NativeFrame3D out;
    out.omittedFields_.set();
    if (!obj.is_object()) { return out; }
    for (const auto& [key, val] : obj.items()) {
        if (key == "tick") {
            if (val.is_number()) {
                out.tick = detail::toInt64(val);
                out.omittedFields_.reset(0);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "generation") {
            if (val.is_number()) {
                out.generation = detail::toInt64(val);
                out.omittedFields_.reset(1);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "sceneId") {
            if (val.is_string()) {
                out.sceneId = val.get<std::string>();
                out.omittedFields_.reset(2);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "events") {
            if (val.is_array()) {
                out.events = [&]() { std::vector<NativeGameEvent> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameEvent(el)); } return v; }();
                out.omittedFields_.reset(3);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "presentationEvents") {
            if (val.is_array()) {
                out.presentationEvents = [&]() { std::vector<NativePresentationEvent> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativePresentationEvent(el)); } return v; }();
                out.omittedFields_.reset(4);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "hostRequests") {
            if (val.is_array()) {
                out.hostRequests = [&]() { std::vector<NativeSaveRequest> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeSaveRequest(el)); } return v; }();
                out.omittedFields_.reset(5);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "queryResults") {
            if (val.is_array()) {
                out.queryResults = [&]() { std::vector<NativeFrame2DQueryResultsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeFrame2DQueryResultsItem::fromJson(el)); } return v; }();
                out.omittedFields_.reset(6);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "music") {
            if (val.is_array()) {
                out.music = [&]() { std::vector<NativePresentationEvent> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativePresentationEvent(el)); } return v; }();
                out.omittedFields_.reset(7);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "score") {
            if (val.is_number()) {
                out.score = val.get<double>();
                out.omittedFields_.reset(8);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "health") {
            if (val.is_number()) {
                out.health = val.get<double>();
                out.omittedFields_.reset(9);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "logs") {
            if (val.is_array()) {
                out.logs = [&]() { std::vector<NativeFrame2DLogsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeFrame2DLogsItem::fromJson(el)); } return v; }();
                out.omittedFields_.reset(10);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "hud") {
            if (val.is_array()) {
                out.hud = [&]() { std::vector<NativeGameHudWidget> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(fromJson_NativeGameHudWidget(el)); } return v; }();
                out.omittedFields_.reset(11);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "dimension") {
            if (val.is_string()) {
                out.dimension = val.get<std::string>();
                out.omittedFields_.reset(12);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "environment") {
            if (val.is_object()) {
                out.environment = NativeGameEnvironment3D::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "presentation") {
            if (val.is_object()) {
                out.presentation = NativeGamePresentation::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "ui") {
            if (val.is_object()) {
                out.ui = NativeGameUiFrame::fromJson(val);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "particles") {
            if (val.is_array()) {
                out.particles = [&]() { std::vector<NativeGameParticleSample> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGameParticleSample::fromJson(el)); } return v; }();
                out.omittedFields_.reset(13);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "authoredOrder") {
            if (val.is_object()) {
                out.authoredOrder = [&]() { std::map<std::string, int64_t> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, detail::toInt64(mv)); } return m; }();
                out.omittedFields_.reset(14);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "worldTransforms") {
            if (val.is_object()) {
                out.worldTransforms = [&]() { std::map<std::string, NativeGameTransform> m; for (const auto& [mk, mv] : val.items()) { m.emplace(mk, NativeGameTransform::fromJson(mv)); } return m; }();
                out.omittedFields_.reset(15);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "entities") {
            if (val.is_array()) {
                out.entities = [&]() { std::vector<NativeFrameEntity3D> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeFrameEntity3D::fromJson(el)); } return v; }();
                out.omittedFields_.reset(16);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "camera") {
            out.camera = fromJson_NativeFrame3DCamera(val);
            out.omittedFields_.reset(17);
        }
        else if (key == "lighting") {
            if (val.is_object()) {
                out.lighting = NativeFrame3DLighting::fromJson(val);
                out.omittedFields_.reset(18);
            } else {
                out.extras[key] = val;
            }
        }
        else if (key == "backgrounds") {
            if (val.is_array()) {
                out.backgrounds = [&]() { std::vector<NativeGame2dSceneBackgroundsItem> v; v.reserve(val.size()); for (const auto& el : val) { v.push_back(NativeGame2dSceneBackgroundsItem::fromJson(el)); } return v; }();
                out.omittedFields_.reset(19);
            } else {
                out.extras[key] = val;
            }
        }
        else {
            out.extras[key] = val;
        }
    }
    return out;
}

nlohmann::json NativeFrame3D::toJson() const {
    nlohmann::json obj = extras.is_object() ? extras : nlohmann::json::object();
    if (!omittedFields_.test(0)) {
        obj["tick"] = nlohmann::json(tick);
    }
    if (!omittedFields_.test(1)) {
        obj["generation"] = nlohmann::json(generation);
    }
    if (!omittedFields_.test(2)) {
        obj["sceneId"] = nlohmann::json(sceneId);
    }
    if (!omittedFields_.test(3)) {
        obj["events"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (events)) { a.push_back(toJson_NativeGameEvent(el)); } return a; }();
    }
    if (!omittedFields_.test(4)) {
        obj["presentationEvents"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (presentationEvents)) { a.push_back(toJson_NativePresentationEvent(el)); } return a; }();
    }
    if (!omittedFields_.test(5)) {
        obj["hostRequests"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (hostRequests)) { a.push_back(toJson_NativeSaveRequest(el)); } return a; }();
    }
    if (!omittedFields_.test(6)) {
        obj["queryResults"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (queryResults)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(7)) {
        obj["music"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (music)) { a.push_back(toJson_NativePresentationEvent(el)); } return a; }();
    }
    if (!omittedFields_.test(8)) {
        obj["score"] = nlohmann::json(score);
    }
    if (!omittedFields_.test(9)) {
        obj["health"] = nlohmann::json(health);
    }
    if (!omittedFields_.test(10)) {
        obj["logs"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (logs)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(11)) {
        obj["hud"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (hud)) { a.push_back(toJson_NativeGameHudWidget(el)); } return a; }();
    }
    if (!omittedFields_.test(12)) {
        obj["dimension"] = nlohmann::json(dimension);
    }
    if (environment.has_value()) {
        obj["environment"] = (*environment).toJson();
    }
    if (presentation.has_value()) {
        obj["presentation"] = (*presentation).toJson();
    }
    if (ui.has_value()) {
        obj["ui"] = (*ui).toJson();
    }
    if (!omittedFields_.test(13)) {
        obj["particles"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (particles)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(14)) {
        obj["authoredOrder"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (authoredOrder)) { o[mk] = nlohmann::json(mv); } return o; }();
    }
    if (!omittedFields_.test(15)) {
        obj["worldTransforms"] = [&]() { nlohmann::json o = nlohmann::json::object(); for (const auto& [mk, mv] : (worldTransforms)) { o[mk] = (mv).toJson(); } return o; }();
    }
    if (!omittedFields_.test(16)) {
        obj["entities"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (entities)) { a.push_back((el).toJson()); } return a; }();
    }
    if (!omittedFields_.test(17)) {
        obj["camera"] = toJson_NativeFrame3DCamera(camera);
    }
    if (!omittedFields_.test(18)) {
        obj["lighting"] = (lighting).toJson();
    }
    if (!omittedFields_.test(19)) {
        obj["backgrounds"] = [&]() { nlohmann::json a = nlohmann::json::array(); for (const auto& el : (backgrounds)) { a.push_back((el).toJson()); } return a; }();
    }
    return obj;
}

NativeFrame fromJson_NativeFrame(const nlohmann::json& val) {
    if (val.is_object()) {
        const auto discIt = val.find("dimension");
        if (discIt != val.end()) {
            const auto& disc = *discIt;
            if (disc.is_string() && disc.get_ref<const std::string&>() == "2d") {
                return NativeFrame2D::fromJson(val);
            }
            if (disc.is_string() && disc.get_ref<const std::string&>() == "3d") {
                return NativeFrame3D::fromJson(val);
            }
        }
    }
    return val;
}

nlohmann::json toJson_NativeFrame(const NativeFrame& val) {
    return std::visit([](const auto& item) -> nlohmann::json {
        using T = std::decay_t<decltype(item)>;
        if constexpr (std::is_same_v<T, NativeFrame2D>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, NativeFrame3D>) {
            return (item).toJson();
        }
        else if constexpr (std::is_same_v<T, nlohmann::json>) {
            return item;
        }
        return nlohmann::json(nullptr);
    }, val);
}

}  // namespace nodetool::game::schema
