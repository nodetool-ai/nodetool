// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/src/native-game.ts
// Regenerate with: npx tsx packages/protocol/scripts/generate-native-game-cpp.ts

#pragma once

#include "NativeGameTypes.h"
#include <array>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string_view>

namespace nodetool::game::schema::components {

enum class AuthoredComponentId : std::uint16_t {
    Transform3D = 0,
    Body3D,
    Collider3D,
    Character3D,
    Visual3D,
    Camera3D,
    Animator3D,
    Light3D,
    Decal3D,
    Particles3D,
    Transform2D,
    Body2D,
    Collider2D,
    Sprite2D,
    Animator2D,
    Tilemap2D,
    Camera2D,
    Light2D,
    Gameplay,
    Props,
    AssetRefs,
    Behaviors,
    PrefabInstance,
    Count
};

enum class ComponentFlags : std::uint32_t {
    None                = 0,
    Serialized          = 1u << 0,
    Inspectable         = 1u << 1,
    CustomWidget        = 1u << 2,
    Removable           = 1u << 3,
    Required            = 1u << 4,
    ScriptReadable      = 1u << 5,
    ScriptWritable      = 1u << 6,
    Dim3D               = 1u << 7,
    Dim2D               = 1u << 8,
    PhysicsOwned        = 1u << 9,
    RequiresEnvironment = 1u << 10,
    RequiresEditorInput = 1u << 11,
};

inline constexpr ComponentFlags operator|(ComponentFlags lhs, ComponentFlags rhs) noexcept {
    return static_cast<ComponentFlags>(
        static_cast<std::uint32_t>(lhs) | static_cast<std::uint32_t>(rhs));
}

inline constexpr ComponentFlags operator&(ComponentFlags lhs, ComponentFlags rhs) noexcept {
    return static_cast<ComponentFlags>(
        static_cast<std::uint32_t>(lhs) & static_cast<std::uint32_t>(rhs));
}

inline constexpr std::uint32_t toFlagBits(ComponentFlags flags) noexcept {
    return static_cast<std::uint32_t>(flags);
}

inline constexpr bool hasFlag(std::uint32_t flags, ComponentFlags flag) noexcept {
    const auto bit = static_cast<std::uint32_t>(flag);
    return bit != 0u && (flags & bit) == bit;
}

inline constexpr bool hasFlag(ComponentFlags flags, ComponentFlags flag) noexcept {
    return hasFlag(static_cast<std::uint32_t>(flags), flag);
}

enum class ReflectionTarget : std::uint8_t { None, Struct, Variant };

struct ComponentDescriptor {
    AuthoredComponentId id;
    std::string_view key;
    std::string_view displayName;
    ReflectionTarget reflectionKind;
    std::string_view reflectionName;
    std::string_view defaultVariant;
    std::uint32_t flags;
};

namespace detail {
inline constexpr std::array<ComponentDescriptor, 23> kAllAuthoredComponents = {{
    {AuthoredComponentId::Transform3D, "transform", "Transform 3D", ReflectionTarget::Struct, "NativeGameTransform", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Required | ComponentFlags::ScriptReadable | ComponentFlags::ScriptWritable | ComponentFlags::Dim3D)},
    {AuthoredComponentId::Body3D, "body", "Body 3D", ReflectionTarget::Struct, "NativeGameBody", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::PhysicsOwned | ComponentFlags::ScriptReadable | ComponentFlags::ScriptWritable | ComponentFlags::Dim3D)},
    {AuthoredComponentId::Collider3D, "collider", "Collider 3D", ReflectionTarget::Variant, "NativeGameCollider", "box", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::PhysicsOwned | ComponentFlags::ScriptReadable | ComponentFlags::Dim3D)},
    {AuthoredComponentId::Character3D, "character", "Character 3D", ReflectionTarget::Struct, "NativeGameCharacter", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::PhysicsOwned | ComponentFlags::ScriptReadable | ComponentFlags::ScriptWritable | ComponentFlags::Dim3D)},
    {AuthoredComponentId::Visual3D, "visual", "Visual 3D", ReflectionTarget::Variant, "NativeGameVisual", "primitive", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::ScriptReadable | ComponentFlags::Dim3D)},
    {AuthoredComponentId::Camera3D, "camera3d", "Camera 3D", ReflectionTarget::Struct, "NativeGameCamera3D", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::ScriptReadable | ComponentFlags::Dim3D)},
    {AuthoredComponentId::Animator3D, "animator3d", "Animator 3D", ReflectionTarget::Struct, "NativeGameAnimator3D", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::RequiresEnvironment | ComponentFlags::RequiresEditorInput | ComponentFlags::ScriptReadable | ComponentFlags::Dim3D)},
    {AuthoredComponentId::Light3D, "light3d", "Light 3D", ReflectionTarget::Variant, "NativeGameLight3D", "point", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::RequiresEnvironment | ComponentFlags::Dim3D)},
    {AuthoredComponentId::Decal3D, "decal3d", "Decal 3D", ReflectionTarget::Struct, "NativeGameDecal3D", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::RequiresEnvironment | ComponentFlags::RequiresEditorInput | ComponentFlags::Dim3D)},
    {AuthoredComponentId::Particles3D, "particles", "Particles 3D", ReflectionTarget::Struct, "NativeGameParticles", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::CustomWidget | ComponentFlags::Removable | ComponentFlags::RequiresEnvironment | ComponentFlags::Dim3D)},
    {AuthoredComponentId::Transform2D, "transform", "Transform 2D", ReflectionTarget::Struct, "NativeGame2dTransform", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Required | ComponentFlags::ScriptReadable | ComponentFlags::ScriptWritable | ComponentFlags::Dim2D)},
    {AuthoredComponentId::Body2D, "body2d", "Body 2D", ReflectionTarget::Struct, "NativeGame2dEntityBody2d", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::PhysicsOwned | ComponentFlags::ScriptReadable | ComponentFlags::ScriptWritable | ComponentFlags::Dim2D)},
    {AuthoredComponentId::Collider2D, "collider2d", "Collider 2D", ReflectionTarget::Struct, "NativeGame2dEntityCollider2d", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::PhysicsOwned | ComponentFlags::ScriptReadable | ComponentFlags::Dim2D)},
    {AuthoredComponentId::Sprite2D, "sprite", "Sprite 2D", ReflectionTarget::Struct, "NativeGame2dEntitySprite", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::RequiresEditorInput | ComponentFlags::ScriptReadable | ComponentFlags::Dim2D)},
    {AuthoredComponentId::Animator2D, "animator", "Animator 2D", ReflectionTarget::Struct, "NativeGame2dEntityAnimator", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::CustomWidget | ComponentFlags::Removable | ComponentFlags::ScriptReadable | ComponentFlags::Dim2D)},
    {AuthoredComponentId::Tilemap2D, "tilemap", "Tilemap 2D", ReflectionTarget::Struct, "NativeGame2dEntityTilemap", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::CustomWidget | ComponentFlags::Removable | ComponentFlags::PhysicsOwned | ComponentFlags::RequiresEditorInput | ComponentFlags::Dim2D)},
    {AuthoredComponentId::Camera2D, "camera2d", "Camera 2D", ReflectionTarget::Struct, "NativeGame2dEntityCamera2d", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::ScriptReadable | ComponentFlags::Dim2D)},
    {AuthoredComponentId::Light2D, "light2d", "Light 2D", ReflectionTarget::Struct, "NativeGame2dEntityLight2d", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::Dim2D)},
    {AuthoredComponentId::Gameplay, "gameplay", "Gameplay", ReflectionTarget::Struct, "NativeGameGameplay", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::Inspectable | ComponentFlags::Removable | ComponentFlags::ScriptReadable | ComponentFlags::ScriptWritable)},
    {AuthoredComponentId::Props, "props", "Props", ReflectionTarget::None, "", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::CustomWidget | ComponentFlags::ScriptReadable)},
    {AuthoredComponentId::AssetRefs, "assetIds", "Asset Refs", ReflectionTarget::None, "", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::CustomWidget)},
    {AuthoredComponentId::Behaviors, "behaviors", "Behaviors", ReflectionTarget::None, "", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::CustomWidget)},
    {AuthoredComponentId::PrefabInstance, "prefabId", "Prefab Instance", ReflectionTarget::None, "", "", toFlagBits(ComponentFlags::Serialized | ComponentFlags::CustomWidget)},
}};
}  // namespace detail

inline constexpr std::size_t kAuthoredComponentCount =
    static_cast<std::size_t>(AuthoredComponentId::Count);
static_assert(detail::kAllAuthoredComponents.size() == kAuthoredComponentCount);

inline constexpr std::span<const ComponentDescriptor> allAuthoredComponents() noexcept {
    return detail::kAllAuthoredComponents;
}

inline constexpr const ComponentDescriptor* findAuthoredComponentByKey(std::string_view key) noexcept {
    for (const auto& entry : detail::kAllAuthoredComponents) {
        if (entry.key == key) return &entry;
    }
    return nullptr;
}

inline constexpr const ComponentDescriptor* findAuthoredComponentByKey(
    std::string_view key,
    ComponentFlags dimensionFlag
) noexcept {
    const bool want3d = hasFlag(dimensionFlag, ComponentFlags::Dim3D);
    const bool want2d = hasFlag(dimensionFlag, ComponentFlags::Dim2D);
    for (const auto& entry : detail::kAllAuthoredComponents) {
        if (entry.key != key) continue;
        if (want3d && !want2d && hasFlag(entry.flags, ComponentFlags::Dim2D)) continue;
        if (want2d && !want3d && hasFlag(entry.flags, ComponentFlags::Dim3D)) continue;
        return &entry;
    }
    return nullptr;
}

inline constexpr const ComponentDescriptor* findAuthoredComponentById(AuthoredComponentId id) noexcept {
    const auto idx = static_cast<std::size_t>(id);
    if (idx < detail::kAllAuthoredComponents.size() && detail::kAllAuthoredComponents[idx].id == id) {
        return &detail::kAllAuthoredComponents[idx];
    }
    for (const auto& entry : detail::kAllAuthoredComponents) {
        if (entry.id == id) return &entry;
    }
    return nullptr;
}

template <typename...>
struct TypeList {};

using AuthoredComponent3DTypes = TypeList<
    NativeGameTransform,
    NativeGameBody,
    NativeGameCollider,
    NativeGameCharacter,
    NativeGameVisual,
    NativeGameCamera3D,
    NativeGameAnimator3D,
    NativeGameLight3D,
    NativeGameDecal3D,
    NativeGameParticles,
    NativeGameGameplay
>;

using AuthoredComponent2DTypes = TypeList<
    NativeGame2dTransform,
    NativeGame2dEntityBody2d,
    NativeGame2dEntityCollider2d,
    NativeGame2dEntitySprite,
    NativeGame2dEntityAnimator,
    NativeGame2dEntityTilemap,
    NativeGame2dEntityCamera2d,
    NativeGame2dEntityLight2d,
    NativeGameGameplay
>;

using AuthoredComponentList = TypeList<
    NativeGameTransform,
    NativeGameBody,
    NativeGameCollider,
    NativeGameCharacter,
    NativeGameVisual,
    NativeGameCamera3D,
    NativeGameAnimator3D,
    NativeGameLight3D,
    NativeGameDecal3D,
    NativeGameParticles,
    NativeGame2dTransform,
    NativeGame2dEntityBody2d,
    NativeGame2dEntityCollider2d,
    NativeGame2dEntitySprite,
    NativeGame2dEntityAnimator,
    NativeGame2dEntityTilemap,
    NativeGame2dEntityCamera2d,
    NativeGame2dEntityLight2d,
    NativeGameGameplay
>;

}  // namespace nodetool::game::schema::components
