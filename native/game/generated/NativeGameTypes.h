// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/src/native-game.ts
// Regenerate with: npx tsx packages/protocol/scripts/generate-native-game-cpp.ts

// Skipped refinements (validation-only; Schema.cpp enforces strict ingress validation): 6
//   1. NativeGameDocument|0.scenes[].joints[] (NativeGameJoint3D, def=object): refine#1
//   2. NativeGameDocument|0.scenes[].joints[] (NativeGameJoint3D, def=object): refine#2
//   3. NativeGameDocument|0.scenes[].joints[] (NativeGameJoint3D, def=object): refine#3
//   4. NativeGameDocument|0.camera|0 (NativeGameFixedCamera, def=object): refine#1
//   5. NativeGameDocument|0.camera|1 (NativeGameFirstPersonCamera, def=object): refine#1
//   6. NativeGameScriptCommand|14.data (NativeSaveData, def=record): superRefine#1

#pragma once

#include <array>
#include <bitset>
#include <cstddef>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <tuple>
#include <type_traits>
#include <variant>
#include <vector>

namespace nodetool::game::schema {

// Opaque canonical JSON text for open guest payloads (props, save data, emit payloads).
// Keeps <nlohmann/json.hpp> out of internal headers; parsed only at boundary codecs and ScriptHost.
struct OpaqueJson {
    std::string raw = "null";
    bool operator==(const OpaqueJson&) const = default;
    bool isNull() const noexcept { return raw.empty() || raw == "null"; }
    bool isEmptyObject() const noexcept { return raw.empty() || raw == "{}"; }
};

// Distinguishes an omitted optional key from an explicit JSON null.
template <typename T>
struct Nullable {
    std::optional<T> value;
    bool operator==(const Nullable&) const = default;
};

struct NativeGameEnvironment3DAmbient;
struct NativeGameEnvironment3DFog;
struct NativeGameEnvironment3DShadowsCascades;
struct NativeGameEnvironment3DShadows;
struct NativeGameEnvironment3DSkyColor;
struct NativeGameEnvironment3DSkyProcedural;
struct NativeGameEnvironment3DPostProcessingBloom;
struct NativeGameEnvironment3DPostProcessingVignette;
struct NativeGameEnvironment3DPostProcessing;
struct NativeGameEnvironment3D;
struct NativeGameJoint3D;
struct NativeGameTransform;
struct NativeGameBehavior;
struct NativeGamePrefabOverride;
struct NativeGameBody;
struct NativeGameColliderOption0;
struct NativeGameColliderOption1;
struct NativeGameColliderSubShape;
struct NativeGameColliderOption2;
struct NativeGameCharacterMotor;
struct NativeGameCharacter;
struct NativeGameGameplay;
struct NativeGameMaterial3D;
struct NativeGameVisualPrimitive;
struct NativeGameVisualModel;
struct NativeGameCamera3DProjection;
struct NativeGameCamera3DBehavior;
struct NativeGameCamera3D;
struct NativeGameAnimator3D;
struct NativeGameLight3DDirectional;
struct NativeGameLight3DPoint;
struct NativeGameDecal3DSize;
struct NativeGameDecal3D;
struct NativeGameParticleEmitterBurstsItem;
struct NativeGameParticleEmitterShapePoint;
struct NativeGameParticleEmitterShapeSphere;
struct NativeGameParticleEmitterShapeCone;
struct NativeGameParticleEmitterShapeBoxSize;
struct NativeGameParticleEmitterShapeBox;
struct NativeGameParticleEmitterLifetimeOption1;
struct NativeGameParticleEmitterSpeedOption1;
struct NativeGameParticleEmitterSizeOption1;
struct NativeGameParticleEmitterRotationOption1;
struct NativeGameParticleEmitterSizeOverLifetimeItem;
struct NativeGameParticleEmitterOpacityOverLifetimeItem;
struct NativeGameParticleEmitterColorOverLifetimeItem;
struct NativeGameParticleEmitterGravity;
struct NativeGameParticleRenderBillboard;
struct NativeGameParticleRenderStretched;
struct NativeGameParticleRenderMesh;
struct NativeGameParticleEmitter;
struct NativeGameParticles;
struct NativeGamePlayerSpawn;
struct NativeGameReplicationProperty;
struct NativeGameReplication;
struct NativeGameEntity;
struct NativeGameScene;
struct NativeGamePrefab;
struct NativeGameScript;
struct NativeGameAssetImportSettings;
struct NativeGameAsset;
struct NativeGameInputAction;
struct NativeGameFixedCamera;
struct NativeGameFirstPersonCamera;
struct NativeGamePresentation;
struct NativeGameUiTreeNodesItemPanelAnchor;
struct NativeGameUiTreeNodesItemPanelOffset;
struct NativeGameUiTreeNodesItemPanel;
struct NativeGameUiTreeNodesItemText;
struct NativeGameUiTreeNodesItemBar;
struct NativeGameUiTree;
struct NativeGameHudWidgetText;
struct NativeGameHudWidgetButton;
struct NativeGameMultiplayerConfig;
struct NativeGamePhysicsMaterial;
struct NativeGameTouchButtonPosition;
struct NativeGameTouchButton;
struct NativeGameTouchControls;
struct NativeGame3dDocument;
struct NativeGame2dTransform;
struct NativeGame2dPrefabOverride;
struct NativeGame2dEntityBody2dVelocity;
struct NativeGame2dEntityBody2d;
struct NativeGame2dEntityCollider2d;
struct NativeGame2dEntitySpriteFrame;
struct NativeGame2dEntitySprite;
struct NativeGame2dEntityAnimatorClipsValue;
struct NativeGame2dEntityAnimator;
struct NativeGame2dEntityTilemapTilesItem;
struct NativeGame2dEntityTilemap;
struct NativeGame2dEntityCamera2d;
struct NativeGame2dEntityLight2d;
struct NativeGame2dEntity;
struct NativeGame2dVector;
struct NativeGame2dSceneLightingAmbient;
struct NativeGame2dSceneLightingPointsItem;
struct NativeGame2dSceneLighting;
struct NativeGame2dSceneBackgroundsItemParallax;
struct NativeGame2dSceneBackgroundsItem;
struct NativeGame2dScene;
struct NativeGame2dPrefab;
struct NativeGame2dAssetPivot;
struct NativeGame2dAssetTrim;
struct NativeGame2dAsset;
struct NativeGame2dDocument;
struct NativeGameScriptCommandSpawn;
struct NativeGameScriptCommandDespawn;
struct NativeGameScriptCommandSetPosition;
struct NativeGameScriptCommandSetVelocity;
struct NativeGameScriptCommandApplyImpulse;
struct NativeGameScriptCommandMove;
struct NativeGameScriptCommandEmit;
struct NativeGameScriptCommandQuery;
struct NativeGameScriptCommandScore;
struct NativeGameScriptCommandHealth;
struct NativeGameScriptCommandTransition;
struct NativeGameScriptCommandAudio;
struct NativeGameScriptCommandStopAudio;
struct NativeGameScriptCommandParticles;
struct NativeSaveCommand;
struct NativeLoadCommand;
struct NativeGameScriptCommandUi;
struct NativeGameScriptCommandEmitParticles;
struct NativeGameScriptCommandSetVisual;
struct NativeGame2dScriptCommandSpawn;
struct NativeGame2dScriptCommandPlayAnimation;
struct NativeGame2dVisualOverride;
struct NativeGame2dScriptCommandSetVisual;
struct NativeGame2dScriptCommandSetPosition;
struct NativeGame2dScriptCommandSetVelocity;
struct NativeGame2dScriptCommandMove;
struct NativeGame2dScriptCommandQuery;
struct NativeGame2dScriptCommandAudio;
struct NativeGame2dScriptCommandParticles;
struct NativeGameOperationAddScene;
struct NativeGameOperationRemoveScene;
struct NativeGameOperationAddEntity;
struct NativeGameOperationUpdateEntity;
struct NativeGameOperationRemoveEntity;
struct NativeGameOperationCloneEntity;
struct NativeGameOperationAddPrefab;
struct NativeGameOperationRemovePrefab;
struct NativeGameOperationSetScript;
struct NativeGameOperationRemoveScript;
struct NativeGameOperationSetAsset;
struct NativeGameOperationRemoveAsset;
struct NativeGameOperationSetInputActions;
struct NativeGameOperationSetTitle;
struct NativeGameOperationReplaceDocument;
struct NativeGameTransaction;
struct NativeGame2dOperationSetAsset;
struct NativeGame2dOperationAddScene;
struct NativeGame2dOperationAddEntity;
struct NativeGame2dOperationUpdateEntity;
struct NativeGame2dOperationAddPrefab;
struct NativeGame2dOperationReplaceDocument;
struct NativeGame2dTransaction;
struct NativeGameEventOption0;
struct NativeGameEventOption1;
struct NativeGameEventOption2;
struct NativeGameEventOption3;
struct NativePresentationEventOption0;
struct NativePresentationEventOption1;
struct NativePresentationEventOption2;
struct NativePresentationEventOption3;
struct NativeSaveRequestSave;
struct NativeSaveRequestLoad;
struct NativeFrame2DQueryResultsItem;
struct NativeFrame2DLogsItem;
struct NativeFrameEntity2DTouching;
struct NativeFrameEntity2D;
struct NativeFrame2DCamera;
struct NativeFrame2DLightingOption1;
struct NativeFrame2D;
struct NativeGameUiFrameInsets;
struct NativeGameUiFrame;
struct NativeGameParticleSample;
struct NativeFrameEntity3DVisualModel;
struct NativeGame3dVisualOverride;
struct NativeFrameEntity3D;
struct NativeFrame3DCameraOption1;
struct NativeFrame3DLighting;
struct NativeFrame3D;

enum class NativeGameBodyType {
    Static,
    Dynamic,
    Kinematic,
};
std::string_view toJsonString(NativeGameBodyType value) noexcept;
std::optional<NativeGameBodyType> fromJsonString_NativeGameBodyType(std::string_view value) noexcept;

enum class NativeGameColliderOption0Shape {
    Box,
    Sphere,
    Capsule,
};
std::string_view toJsonString(NativeGameColliderOption0Shape value) noexcept;
std::optional<NativeGameColliderOption0Shape> fromJsonString_NativeGameColliderOption0Shape(std::string_view value) noexcept;

enum class NativeGameColliderSubShapeShape {
    Box,
    Sphere,
    Capsule,
};
std::string_view toJsonString(NativeGameColliderSubShapeShape value) noexcept;
std::optional<NativeGameColliderSubShapeShape> fromJsonString_NativeGameColliderSubShapeShape(std::string_view value) noexcept;

enum class NativeGameVisualPrimitiveShape {
    Box,
    Sphere,
    Capsule,
};
std::string_view toJsonString(NativeGameVisualPrimitiveShape value) noexcept;
std::optional<NativeGameVisualPrimitiveShape> fromJsonString_NativeGameVisualPrimitiveShape(std::string_view value) noexcept;

enum class NativeGameMaterial3DAlphaMode {
    Opaque,
    Mask,
    Blend,
};
std::string_view toJsonString(NativeGameMaterial3DAlphaMode value) noexcept;
std::optional<NativeGameMaterial3DAlphaMode> fromJsonString_NativeGameMaterial3DAlphaMode(std::string_view value) noexcept;

enum class NativeGameParticleEmitterSpace {
    World,
    Local,
};
std::string_view toJsonString(NativeGameParticleEmitterSpace value) noexcept;
std::optional<NativeGameParticleEmitterSpace> fromJsonString_NativeGameParticleEmitterSpace(std::string_view value) noexcept;

enum class NativeGameParticleEmitterBlend {
    Normal,
    Additive,
};
std::string_view toJsonString(NativeGameParticleEmitterBlend value) noexcept;
std::optional<NativeGameParticleEmitterBlend> fromJsonString_NativeGameParticleEmitterBlend(std::string_view value) noexcept;

enum class NativeGameReplicationOwnerMode {
    Server,
    Player,
    None,
};
std::string_view toJsonString(NativeGameReplicationOwnerMode value) noexcept;
std::optional<NativeGameReplicationOwnerMode> fromJsonString_NativeGameReplicationOwnerMode(std::string_view value) noexcept;

enum class NativeGameReplicationPropertyValueType {
    Bool,
    Number,
    String,
};
std::string_view toJsonString(NativeGameReplicationPropertyValueType value) noexcept;
std::optional<NativeGameReplicationPropertyValueType> fromJsonString_NativeGameReplicationPropertyValueType(std::string_view value) noexcept;

enum class NativeGameReplicationPropertyAudience {
    All,
    Owner,
};
std::string_view toJsonString(NativeGameReplicationPropertyAudience value) noexcept;
std::optional<NativeGameReplicationPropertyAudience> fromJsonString_NativeGameReplicationPropertyAudience(std::string_view value) noexcept;

enum class NativeGameScriptLanguage {
    Js,
    Luau,
};
std::string_view toJsonString(NativeGameScriptLanguage value) noexcept;
std::optional<NativeGameScriptLanguage> fromJsonString_NativeGameScriptLanguage(std::string_view value) noexcept;

enum class NativeGameAssetKind {
    Model,
    Image,
    Audio,
    Font,
    Collider,
    Buffer,
};
std::string_view toJsonString(NativeGameAssetKind value) noexcept;
std::optional<NativeGameAssetKind> fromJsonString_NativeGameAssetKind(std::string_view value) noexcept;

enum class NativeGameUiTreeNodesItemTextAlign {
    Left,
    Center,
    Right,
};
std::string_view toJsonString(NativeGameUiTreeNodesItemTextAlign value) noexcept;
std::optional<NativeGameUiTreeNodesItemTextAlign> fromJsonString_NativeGameUiTreeNodesItemTextAlign(std::string_view value) noexcept;

enum class NativeGameUiTreeNodesItemBarDirection {
    LeftToRight,
    RightToLeft,
    BottomToTop,
    TopToBottom,
};
std::string_view toJsonString(NativeGameUiTreeNodesItemBarDirection value) noexcept;
std::optional<NativeGameUiTreeNodesItemBarDirection> fromJsonString_NativeGameUiTreeNodesItemBarDirection(std::string_view value) noexcept;

enum class NativeGameTouchControlsLayout {
    TwinStick,
    DpadButtons,
};
std::string_view toJsonString(NativeGameTouchControlsLayout value) noexcept;
std::optional<NativeGameTouchControlsLayout> fromJsonString_NativeGameTouchControlsLayout(std::string_view value) noexcept;

enum class NativeGame2dEntityBody2dType {
    Static,
    Kinematic,
};
std::string_view toJsonString(NativeGame2dEntityBody2dType value) noexcept;
std::optional<NativeGame2dEntityBody2dType> fromJsonString_NativeGame2dEntityBody2dType(std::string_view value) noexcept;

enum class NativeGame2dEntitySpriteBlend {
    Normal,
    Additive,
};
std::string_view toJsonString(NativeGame2dEntitySpriteBlend value) noexcept;
std::optional<NativeGame2dEntitySpriteBlend> fromJsonString_NativeGame2dEntitySpriteBlend(std::string_view value) noexcept;

enum class NativeGame2dEntitySpriteFaceMotion {
    Left,
    Right,
};
std::string_view toJsonString(NativeGame2dEntitySpriteFaceMotion value) noexcept;
std::optional<NativeGame2dEntitySpriteFaceMotion> fromJsonString_NativeGame2dEntitySpriteFaceMotion(std::string_view value) noexcept;

enum class NativeGame2dSceneBackgroundsItemMode {
    None,
    Repeat,
    RepeatX,
    Mirror,
};
std::string_view toJsonString(NativeGame2dSceneBackgroundsItemMode value) noexcept;
std::optional<NativeGame2dSceneBackgroundsItemMode> fromJsonString_NativeGame2dSceneBackgroundsItemMode(std::string_view value) noexcept;

enum class NativeGame2dSceneBackgroundsItemSampling {
    Nearest,
    Linear,
};
std::string_view toJsonString(NativeGame2dSceneBackgroundsItemSampling value) noexcept;
std::optional<NativeGame2dSceneBackgroundsItemSampling> fromJsonString_NativeGame2dSceneBackgroundsItemSampling(std::string_view value) noexcept;

enum class NativeGame2dAssetSampling {
    Nearest,
    Linear,
};
std::string_view toJsonString(NativeGame2dAssetSampling value) noexcept;
std::optional<NativeGame2dAssetSampling> fromJsonString_NativeGame2dAssetSampling(std::string_view value) noexcept;

enum class NativeSaveScope {
    Progress,
    Settings,
};
std::string_view toJsonString(NativeSaveScope value) noexcept;
std::optional<NativeSaveScope> fromJsonString_NativeSaveScope(std::string_view value) noexcept;

enum class NativeGameEventOption0Phase {
    Enter,
    Stay,
    Exit,
};
std::string_view toJsonString(NativeGameEventOption0Phase value) noexcept;
std::optional<NativeGameEventOption0Phase> fromJsonString_NativeGameEventOption0Phase(std::string_view value) noexcept;

enum class NativeGameParticleSampleBlend {
    Normal,
    Additive,
};
std::string_view toJsonString(NativeGameParticleSampleBlend value) noexcept;
std::optional<NativeGameParticleSampleBlend> fromJsonString_NativeGameParticleSampleBlend(std::string_view value) noexcept;

struct NativeGameEnvironment3DAmbient {
    std::string color{};
    double intensity{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_intensity = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DAmbient&) const = default;
};

struct NativeGameEnvironment3DFog {
    std::string kind{};
    std::string color{};
    double density = 0.02;
    double baseHeight = 0.0;
    double heightFalloff = 0.2;
    double maxOpacity = 1.0;
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_color = 1;
    static constexpr std::size_t kOmitted_density = 2;
    static constexpr std::size_t kOmitted_baseHeight = 3;
    static constexpr std::size_t kOmitted_heightFalloff = 4;
    static constexpr std::size_t kOmitted_maxOpacity = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DFog&) const = default;
};

using NativeGameEnvironment3DShadowsMapSize = std::variant<int64_t, OpaqueJson>;

struct NativeGameEnvironment3DShadowsCascades {
    int64_t count = 3;
    double split = 0.5;
    double maxDistance = 200.0;
    static constexpr std::size_t kOmitted_count = 0;
    static constexpr std::size_t kOmitted_split = 1;
    static constexpr std::size_t kOmitted_maxDistance = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DShadowsCascades&) const = default;
};

struct NativeGameEnvironment3DShadows {
    bool enabled{};
    NativeGameEnvironment3DShadowsMapSize mapSize{};
    double extent{};
    std::optional<NativeGameEnvironment3DShadowsCascades> cascades{};
    static constexpr std::size_t kOmitted_enabled = 0;
    static constexpr std::size_t kOmitted_mapSize = 1;
    static constexpr std::size_t kOmitted_extent = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DShadows&) const = default;
};

struct NativeGameEnvironment3DSkyColor {
    std::string kind{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DSkyColor&) const = default;
};

struct NativeGameEnvironment3DSkyProcedural {
    std::string kind{};
    std::optional<std::string> sunEntityId{};
    double turbidity = 10.0;
    double rayleigh = 2.0;
    std::string groundColor = std::string("#3d3a36");
    double intensity = 1.0;
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_turbidity = 1;
    static constexpr std::size_t kOmitted_rayleigh = 2;
    static constexpr std::size_t kOmitted_groundColor = 3;
    static constexpr std::size_t kOmitted_intensity = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DSkyProcedural&) const = default;
};

using NativeGameEnvironment3DSky = std::variant<NativeGameEnvironment3DSkyColor, NativeGameEnvironment3DSkyProcedural, OpaqueJson>;

struct NativeGameEnvironment3DPostProcessingBloom {
    double threshold = 0.85;
    double softness = 0.1;
    double radius = 0.4;
    double intensity = 1.0;
    static constexpr std::size_t kOmitted_threshold = 0;
    static constexpr std::size_t kOmitted_softness = 1;
    static constexpr std::size_t kOmitted_radius = 2;
    static constexpr std::size_t kOmitted_intensity = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DPostProcessingBloom&) const = default;
};

struct NativeGameEnvironment3DPostProcessingVignette {
    double intensity = 0.4;
    double radius = 0.5;
    double softness = 0.5;
    static constexpr std::size_t kOmitted_intensity = 0;
    static constexpr std::size_t kOmitted_radius = 1;
    static constexpr std::size_t kOmitted_softness = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DPostProcessingVignette&) const = default;
};

struct NativeGameEnvironment3DPostProcessing {
    bool enabled = true;
    double exposure = 1.0;
    std::string toneMapping{};
    std::optional<NativeGameEnvironment3DPostProcessingBloom> bloom{};
    std::optional<NativeGameEnvironment3DPostProcessingVignette> vignette{};
    std::string antialias{};
    static constexpr std::size_t kOmitted_enabled = 0;
    static constexpr std::size_t kOmitted_exposure = 1;
    static constexpr std::size_t kOmitted_toneMapping = 2;
    static constexpr std::size_t kOmitted_antialias = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DPostProcessing&) const = default;
};

struct NativeGameEnvironment3D {
    std::string background = std::string("#202838");
    NativeGameEnvironment3DAmbient ambient{};
    std::optional<NativeGameEnvironment3DFog> fog{};
    NativeGameEnvironment3DShadows shadows{};
    std::optional<NativeGameEnvironment3DSky> sky{};
    NativeGameEnvironment3DPostProcessing postProcessing{};
    static constexpr std::size_t kOmitted_background = 0;
    static constexpr std::size_t kOmitted_ambient = 1;
    static constexpr std::size_t kOmitted_shadows = 2;
    static constexpr std::size_t kOmitted_postProcessing = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameEnvironment3D&) const = default;
};

struct NativeGameJoint3D {
    std::string id{};
    std::string kind{};
    std::string entityA{};
    std::optional<std::string> entityB{};
    std::array<double, 3> anchorA = std::array<double, 3>{0.0, 0.0, 0.0};
    std::array<double, 3> anchorB = std::array<double, 3>{0.0, 0.0, 0.0};
    std::array<double, 3> axisA = std::array<double, 3>{0.0, 1.0, 0.0};
    std::array<double, 3> axisB = std::array<double, 3>{0.0, 1.0, 0.0};
    std::optional<double> minAngle{};
    std::optional<double> maxAngle{};
    std::optional<bool> motorEnabled{};
    std::optional<double> motorTargetVelocity{};
    std::optional<double> maxMotorTorque{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    static constexpr std::size_t kOmitted_entityA = 2;
    static constexpr std::size_t kOmitted_anchorA = 3;
    static constexpr std::size_t kOmitted_anchorB = 4;
    static constexpr std::size_t kOmitted_axisA = 5;
    static constexpr std::size_t kOmitted_axisB = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const NativeGameJoint3D&) const = default;
};

struct NativeGameTransform {
    std::array<double, 3> position = std::array<double, 3>{0.0, 0.0, 0.0};
    std::array<double, 4> rotation = std::array<double, 4>{0.0, 0.0, 0.0, 1.0};
    std::array<double, 3> scale = std::array<double, 3>{1.0, 1.0, 1.0};
    static constexpr std::size_t kOmitted_position = 0;
    static constexpr std::size_t kOmitted_rotation = 1;
    static constexpr std::size_t kOmitted_scale = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameTransform&) const = default;
};

struct NativeGameBehavior {
    std::string id{};
    std::string scriptId{};
    std::map<std::string, OpaqueJson> props = {};
    int64_t maxCommands = 128;
    double maxTickMs = 20.0;
    int64_t maxStateBytes = 65536;
    int64_t maxTimers = 32;
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_scriptId = 1;
    static constexpr std::size_t kOmitted_props = 2;
    static constexpr std::size_t kOmitted_maxCommands = 3;
    static constexpr std::size_t kOmitted_maxTickMs = 4;
    static constexpr std::size_t kOmitted_maxStateBytes = 5;
    static constexpr std::size_t kOmitted_maxTimers = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const NativeGameBehavior&) const = default;
};

struct NativeGamePrefabOverride {
    std::string entityId{};
    std::optional<std::string> name{};
    std::optional<NativeGameTransform> transform{};
    std::optional<std::map<std::string, OpaqueJson>> props{};
    std::optional<std::vector<NativeGameBehavior>> behaviors{};
    std::optional<std::vector<std::string>> assetIds{};
    static constexpr std::size_t kOmitted_entityId = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGamePrefabOverride&) const = default;
};

struct NativeGameBody {
    NativeGameBodyType type{};
    double mass = 1.0;
    std::array<double, 3> velocity = std::array<double, 3>{0.0, 0.0, 0.0};
    std::optional<std::string> materialId{};
    std::optional<double> friction{};
    std::optional<double> restitution{};
    std::optional<double> linearDamping{};
    std::optional<double> angularDamping{};
    std::optional<double> density{};
    std::optional<std::array<double, 3>> angularVelocity{};
    std::optional<bool> ccd{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_mass = 1;
    static constexpr std::size_t kOmitted_velocity = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameBody&) const = default;
};

struct NativeGameColliderOption0 {
    NativeGameColliderOption0Shape shape{};
    std::array<double, 3> halfExtents = std::array<double, 3>{0.5, 0.5, 0.5};
    double radius = 0.5;
    double halfHeight = 0.5;
    bool sensor = false;
    int64_t layer = 0;
    int64_t mask = 65535;
    static constexpr std::size_t kOmitted_shape = 0;
    static constexpr std::size_t kOmitted_halfExtents = 1;
    static constexpr std::size_t kOmitted_radius = 2;
    static constexpr std::size_t kOmitted_halfHeight = 3;
    static constexpr std::size_t kOmitted_sensor = 4;
    static constexpr std::size_t kOmitted_layer = 5;
    static constexpr std::size_t kOmitted_mask = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const NativeGameColliderOption0&) const = default;
};

struct NativeGameColliderOption1 {
    std::string shape{};
    std::vector<std::array<double, 3>> vertices{};
    std::vector<int64_t> indices{};
    bool sensor = false;
    int64_t layer = 0;
    int64_t mask = 65535;
    static constexpr std::size_t kOmitted_shape = 0;
    static constexpr std::size_t kOmitted_vertices = 1;
    static constexpr std::size_t kOmitted_indices = 2;
    static constexpr std::size_t kOmitted_sensor = 3;
    static constexpr std::size_t kOmitted_layer = 4;
    static constexpr std::size_t kOmitted_mask = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGameColliderOption1&) const = default;
};

struct NativeGameColliderSubShape {
    NativeGameColliderSubShapeShape shape{};
    std::array<double, 3> position = std::array<double, 3>{0.0, 0.0, 0.0};
    std::array<double, 4> rotation = std::array<double, 4>{0.0, 0.0, 0.0, 1.0};
    std::array<double, 3> halfExtents = std::array<double, 3>{0.5, 0.5, 0.5};
    double radius = 0.5;
    double halfHeight = 0.5;
    static constexpr std::size_t kOmitted_shape = 0;
    static constexpr std::size_t kOmitted_position = 1;
    static constexpr std::size_t kOmitted_rotation = 2;
    static constexpr std::size_t kOmitted_halfExtents = 3;
    static constexpr std::size_t kOmitted_radius = 4;
    static constexpr std::size_t kOmitted_halfHeight = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGameColliderSubShape&) const = default;
};

struct NativeGameColliderOption2 {
    std::string shape{};
    std::vector<NativeGameColliderSubShape> shapes{};
    bool sensor = false;
    int64_t layer = 0;
    int64_t mask = 65535;
    static constexpr std::size_t kOmitted_shape = 0;
    static constexpr std::size_t kOmitted_shapes = 1;
    static constexpr std::size_t kOmitted_sensor = 2;
    static constexpr std::size_t kOmitted_layer = 3;
    static constexpr std::size_t kOmitted_mask = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGameColliderOption2&) const = default;
};

using NativeGameCollider = std::variant<NativeGameColliderOption0, NativeGameColliderOption1, NativeGameColliderOption2, OpaqueJson>;

struct NativeGameCharacterMotor {
    std::optional<double> acceleration{};
    std::optional<double> braking{};
    std::optional<double> airControl{};
    std::optional<double> maxSlopeDegrees{};
    std::optional<bool> inheritPlatformVelocity{};

    bool operator==(const NativeGameCharacterMotor&) const = default;
};

struct NativeGameCharacter {
    double speed = 5.0;
    double jumpSpeed = 6.0;
    double maxSlopeDegrees = 45.0;
    double stepHeight = 0.3;
    std::optional<NativeGameCharacterMotor> motor{};
    static constexpr std::size_t kOmitted_speed = 0;
    static constexpr std::size_t kOmitted_jumpSpeed = 1;
    static constexpr std::size_t kOmitted_maxSlopeDegrees = 2;
    static constexpr std::size_t kOmitted_stepHeight = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameCharacter&) const = default;
};

struct NativeGameGameplay {
    double health = 100.0;
    double scoreValue = 0.0;
    bool collectible = false;
    std::optional<int64_t> lifetimeTicks{};
    static constexpr std::size_t kOmitted_health = 0;
    static constexpr std::size_t kOmitted_scoreValue = 1;
    static constexpr std::size_t kOmitted_collectible = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameGameplay&) const = default;
};

struct NativeGameMaterial3D {
    std::string color = std::string("#ffffff");
    double metalness = 0.0;
    double roughness = 0.8;
    double opacity = 1.0;
    std::optional<std::string> emissive{};
    NativeGameMaterial3DAlphaMode alphaMode = NativeGameMaterial3DAlphaMode::Opaque;
    double alphaCutoff = 0.5;
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_metalness = 1;
    static constexpr std::size_t kOmitted_roughness = 2;
    static constexpr std::size_t kOmitted_opacity = 3;
    static constexpr std::size_t kOmitted_alphaMode = 4;
    static constexpr std::size_t kOmitted_alphaCutoff = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGameMaterial3D&) const = default;
};

struct NativeGameVisualPrimitive {
    std::string kind{};
    NativeGameVisualPrimitiveShape shape{};
    std::array<double, 4> color = std::array<double, 4>{0.7, 0.7, 0.7, 1.0};
    std::array<double, 3> size = std::array<double, 3>{1.0, 1.0, 1.0};
    std::optional<NativeGameMaterial3D> material{};
    std::optional<bool> castShadow{};
    std::optional<bool> receiveShadow{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_shape = 1;
    static constexpr std::size_t kOmitted_color = 2;
    static constexpr std::size_t kOmitted_size = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameVisualPrimitive&) const = default;
};

struct NativeGameVisualModel {
    std::string kind{};
    std::string assetId{};
    std::optional<bool> cameraRelative{};
    std::optional<bool> castShadow{};
    std::optional<bool> receiveShadow{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_assetId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameVisualModel&) const = default;
};

using NativeGameVisual = std::variant<NativeGameVisualPrimitive, NativeGameVisualModel, OpaqueJson>;

struct NativeGameCamera3DProjection {
    std::string kind{};
    double fov = 60.0;
    double near = 0.1;
    double far = 1000.0;
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_fov = 1;
    static constexpr std::size_t kOmitted_near = 2;
    static constexpr std::size_t kOmitted_far = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameCamera3DProjection&) const = default;
};

struct NativeGameCamera3DBehavior {
    std::string kind{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameCamera3DBehavior&) const = default;
};

struct NativeGameCamera3D {
    NativeGameCamera3DProjection projection{};
    NativeGameCamera3DBehavior behavior{};
    static constexpr std::size_t kOmitted_projection = 0;
    static constexpr std::size_t kOmitted_behavior = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameCamera3D&) const = default;
};

struct NativeGameAnimator3D {
    std::map<std::string, std::string> clips{};
    std::string initialClip{};
    double playbackRate = 1.0;
    bool loop = true;
    static constexpr std::size_t kOmitted_clips = 0;
    static constexpr std::size_t kOmitted_initialClip = 1;
    static constexpr std::size_t kOmitted_playbackRate = 2;
    static constexpr std::size_t kOmitted_loop = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameAnimator3D&) const = default;
};

struct NativeGameLight3DDirectional {
    std::string kind{};
    std::string color{};
    double intensity{};
    bool castShadow = false;
    std::optional<double> shadowBias{};
    std::optional<double> shadowNormalBias{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_color = 1;
    static constexpr std::size_t kOmitted_intensity = 2;
    static constexpr std::size_t kOmitted_castShadow = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameLight3DDirectional&) const = default;
};

struct NativeGameLight3DPoint {
    std::string kind{};
    std::string color{};
    double intensity{};
    double range{};
    double decay = 2.0;
    std::optional<bool> castShadow{};
    std::optional<double> shadowBias{};
    std::optional<double> shadowNormalBias{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_color = 1;
    static constexpr std::size_t kOmitted_intensity = 2;
    static constexpr std::size_t kOmitted_range = 3;
    static constexpr std::size_t kOmitted_decay = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGameLight3DPoint&) const = default;
};

using NativeGameLight3D = std::variant<NativeGameLight3DDirectional, NativeGameLight3DPoint, OpaqueJson>;

struct NativeGameDecal3DSize {
    double x{};
    double y{};
    double z{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    static constexpr std::size_t kOmitted_z = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameDecal3DSize&) const = default;
};

struct NativeGameDecal3D {
    std::string assetId{};
    std::string receiverId{};
    NativeGameDecal3DSize size{};
    double opacity = 1.0;
    int64_t renderOrder = 0;
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_receiverId = 1;
    static constexpr std::size_t kOmitted_size = 2;
    static constexpr std::size_t kOmitted_opacity = 3;
    static constexpr std::size_t kOmitted_renderOrder = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGameDecal3D&) const = default;
};

struct NativeGameParticleEmitterBurstsItem {
    double time = 0.0;
    int64_t count{};
    int64_t cycles = 1;
    double interval = 0.1;
    static constexpr std::size_t kOmitted_time = 0;
    static constexpr std::size_t kOmitted_count = 1;
    static constexpr std::size_t kOmitted_cycles = 2;
    static constexpr std::size_t kOmitted_interval = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterBurstsItem&) const = default;
};

struct NativeGameParticleEmitterShapePoint {
    std::string kind{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterShapePoint&) const = default;
};

struct NativeGameParticleEmitterShapeSphere {
    std::string kind{};
    double radius{};
    bool fromSurface = false;
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_radius = 1;
    static constexpr std::size_t kOmitted_fromSurface = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterShapeSphere&) const = default;
};

struct NativeGameParticleEmitterShapeCone {
    std::string kind{};
    double angle{};
    double radius = 0.0;
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_angle = 1;
    static constexpr std::size_t kOmitted_radius = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterShapeCone&) const = default;
};

struct NativeGameParticleEmitterShapeBoxSize {
    double x{};
    double y{};
    double z = 0.0;
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    static constexpr std::size_t kOmitted_z = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterShapeBoxSize&) const = default;
};

struct NativeGameParticleEmitterShapeBox {
    std::string kind{};
    NativeGameParticleEmitterShapeBoxSize size{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_size = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterShapeBox&) const = default;
};

using NativeGameParticleEmitterShape = std::variant<NativeGameParticleEmitterShapePoint, NativeGameParticleEmitterShapeSphere, NativeGameParticleEmitterShapeCone, NativeGameParticleEmitterShapeBox, OpaqueJson>;

struct NativeGameParticleEmitterLifetimeOption1 {
    double min{};
    double max{};
    static constexpr std::size_t kOmitted_min = 0;
    static constexpr std::size_t kOmitted_max = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterLifetimeOption1&) const = default;
};

using NativeGameParticleEmitterLifetime = std::variant<double, NativeGameParticleEmitterLifetimeOption1, OpaqueJson>;

struct NativeGameParticleEmitterSpeedOption1 {
    double min{};
    double max{};
    static constexpr std::size_t kOmitted_min = 0;
    static constexpr std::size_t kOmitted_max = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterSpeedOption1&) const = default;
};

using NativeGameParticleEmitterSpeed = std::variant<double, NativeGameParticleEmitterSpeedOption1, OpaqueJson>;

struct NativeGameParticleEmitterSizeOption1 {
    double min{};
    double max{};
    static constexpr std::size_t kOmitted_min = 0;
    static constexpr std::size_t kOmitted_max = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterSizeOption1&) const = default;
};

using NativeGameParticleEmitterSize = std::variant<double, NativeGameParticleEmitterSizeOption1, OpaqueJson>;

struct NativeGameParticleEmitterRotationOption1 {
    double min{};
    double max{};
    static constexpr std::size_t kOmitted_min = 0;
    static constexpr std::size_t kOmitted_max = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterRotationOption1&) const = default;
};

using NativeGameParticleEmitterRotation = std::variant<double, NativeGameParticleEmitterRotationOption1, OpaqueJson>;

struct NativeGameParticleEmitterSizeOverLifetimeItem {
    double t{};
    double value{};
    static constexpr std::size_t kOmitted_t = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterSizeOverLifetimeItem&) const = default;
};

struct NativeGameParticleEmitterOpacityOverLifetimeItem {
    double t{};
    double value{};
    static constexpr std::size_t kOmitted_t = 0;
    static constexpr std::size_t kOmitted_value = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterOpacityOverLifetimeItem&) const = default;
};

struct NativeGameParticleEmitterColorOverLifetimeItem {
    double t{};
    std::string color{};
    static constexpr std::size_t kOmitted_t = 0;
    static constexpr std::size_t kOmitted_color = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterColorOverLifetimeItem&) const = default;
};

struct NativeGameParticleEmitterGravity {
    double x{};
    double y{};
    double z = 0.0;
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    static constexpr std::size_t kOmitted_z = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterGravity&) const = default;
};

struct NativeGameParticleRenderBillboard {
    std::string kind{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameParticleRenderBillboard&) const = default;
};

struct NativeGameParticleRenderStretched {
    std::string kind{};
    double length = 1.0;
    double speedScale = 0.1;
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_length = 1;
    static constexpr std::size_t kOmitted_speedScale = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameParticleRenderStretched&) const = default;
};

struct NativeGameParticleRenderMesh {
    std::string kind{};
    std::string shape{};
    std::string align = std::string("world");
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_shape = 1;
    static constexpr std::size_t kOmitted_align = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameParticleRenderMesh&) const = default;
};

using NativeGameParticleRender = std::variant<NativeGameParticleRenderBillboard, NativeGameParticleRenderStretched, NativeGameParticleRenderMesh, OpaqueJson>;

struct NativeGameParticleEmitter {
    std::string id{};
    bool playOnStart = true;
    double duration = 1.0;
    bool loop = true;
    double rate = 10.0;
    std::vector<NativeGameParticleEmitterBurstsItem> bursts = {};
    int64_t maxParticles = 256;
    NativeGameParticleEmitterShape shape{};
    NativeGameParticleEmitterSpace space = NativeGameParticleEmitterSpace::World;
    NativeGameParticleEmitterLifetime lifetime{};
    NativeGameParticleEmitterSpeed speed{};
    NativeGameParticleEmitterSize size{};
    NativeGameParticleEmitterRotation rotation{};
    NativeGameParticleEmitterRotation angularVelocity{};
    std::string color = std::string("#ffffff");
    double opacity = 1.0;
    std::optional<std::vector<NativeGameParticleEmitterSizeOverLifetimeItem>> sizeOverLifetime{};
    std::optional<std::vector<NativeGameParticleEmitterOpacityOverLifetimeItem>> opacityOverLifetime{};
    std::optional<std::vector<NativeGameParticleEmitterColorOverLifetimeItem>> colorOverLifetime{};
    NativeGameParticleEmitterGravity gravity{};
    double drag = 0.0;
    std::optional<NativeGameParticleEmitterBlend> blend{};
    std::optional<bool> unlit{};
    std::optional<NativeGameParticleRender> render{};
    std::optional<double> softness{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_playOnStart = 1;
    static constexpr std::size_t kOmitted_duration = 2;
    static constexpr std::size_t kOmitted_loop = 3;
    static constexpr std::size_t kOmitted_rate = 4;
    static constexpr std::size_t kOmitted_bursts = 5;
    static constexpr std::size_t kOmitted_maxParticles = 6;
    static constexpr std::size_t kOmitted_shape = 7;
    static constexpr std::size_t kOmitted_space = 8;
    static constexpr std::size_t kOmitted_lifetime = 9;
    static constexpr std::size_t kOmitted_speed = 10;
    static constexpr std::size_t kOmitted_size = 11;
    static constexpr std::size_t kOmitted_rotation = 12;
    static constexpr std::size_t kOmitted_angularVelocity = 13;
    static constexpr std::size_t kOmitted_color = 14;
    static constexpr std::size_t kOmitted_opacity = 15;
    static constexpr std::size_t kOmitted_gravity = 16;
    static constexpr std::size_t kOmitted_drag = 17;
    std::bitset<18> omittedFields_{};

    bool operator==(const NativeGameParticleEmitter&) const = default;
};

struct NativeGameParticles {
    std::vector<NativeGameParticleEmitter> emitters{};
    static constexpr std::size_t kOmitted_emitters = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameParticles&) const = default;
};

struct NativeGamePlayerSpawn {
    int64_t slot{};
    std::optional<std::string> team{};
    static constexpr std::size_t kOmitted_slot = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGamePlayerSpawn&) const = default;
};

struct NativeGameReplicationProperty {
    std::string key{};
    NativeGameReplicationPropertyValueType valueType{};
    NativeGameReplicationPropertyAudience audience = NativeGameReplicationPropertyAudience::All;
    std::optional<int64_t> maxBytes{};
    static constexpr std::size_t kOmitted_key = 0;
    static constexpr std::size_t kOmitted_valueType = 1;
    static constexpr std::size_t kOmitted_audience = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameReplicationProperty&) const = default;
};

struct NativeGameReplication {
    std::optional<bool> replicated{};
    std::optional<NativeGameReplicationOwnerMode> ownerMode{};
    std::optional<double> priority{};
    std::optional<std::vector<NativeGameReplicationProperty>> properties{};

    bool operator==(const NativeGameReplication&) const = default;
};

struct NativeGameEntity {
    std::string id{};
    std::string name = std::string("Entity");
    std::optional<std::string> parentId{};
    std::optional<std::string> prefabId{};
    std::vector<NativeGamePrefabOverride> prefabOverrides = {};
    std::optional<NativeGameBody> body{};
    std::optional<NativeGameCollider> collider{};
    std::optional<NativeGameCharacter> character{};
    std::optional<NativeGameGameplay> gameplay{};
    std::optional<NativeGameVisual> visual{};
    std::optional<NativeGameCamera3D> camera3d{};
    std::optional<NativeGameAnimator3D> animator3d{};
    std::optional<NativeGameLight3D> light3d{};
    std::optional<NativeGameDecal3D> decal3d{};
    std::optional<NativeGameParticles> particles{};
    NativeGameTransform transform{};
    std::optional<NativeGamePlayerSpawn> playerSpawn{};
    std::optional<NativeGameReplication> replication{};
    std::map<std::string, OpaqueJson> props = {};
    std::vector<std::string> assetIds = {};
    std::vector<NativeGameBehavior> behaviors = {};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_prefabOverrides = 2;
    static constexpr std::size_t kOmitted_transform = 3;
    static constexpr std::size_t kOmitted_props = 4;
    static constexpr std::size_t kOmitted_assetIds = 5;
    static constexpr std::size_t kOmitted_behaviors = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const NativeGameEntity&) const = default;
};

struct NativeGameScene {
    std::string id{};
    std::string name = std::string("Scene");
    std::optional<std::array<double, 3>> gravity{};
    std::optional<NativeGameEnvironment3D> environment{};
    std::optional<std::string> activeCameraId{};
    std::optional<std::vector<NativeGameJoint3D>> joints{};
    std::vector<NativeGameEntity> entities = {};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_entities = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameScene&) const = default;
};

struct NativeGamePrefab {
    std::string id{};
    std::string name = std::string("Prefab");
    std::vector<NativeGameEntity> entities{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_entities = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGamePrefab&) const = default;
};

struct NativeGameScript {
    std::string id{};
    NativeGameScriptLanguage language = NativeGameScriptLanguage::Js;
    std::string source{};
    int64_t stateVersion = 1;
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_language = 1;
    static constexpr std::size_t kOmitted_source = 2;
    static constexpr std::size_t kOmitted_stateVersion = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameScript&) const = default;
};

struct NativeGameAssetImportSettings {
    int64_t maxVertices = 100000;
    int64_t maxIndices = 300000;
    int64_t maxNodes = 1000;
    static constexpr std::size_t kOmitted_maxVertices = 0;
    static constexpr std::size_t kOmitted_maxIndices = 1;
    static constexpr std::size_t kOmitted_maxNodes = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameAssetImportSettings&) const = default;
};

struct NativeGameAsset {
    std::string id{};
    NativeGameAssetKind kind{};
    std::string digest{};
    std::string path{};
    int64_t size{};
    std::vector<std::string> dependencies = {};
    std::optional<NativeGameAssetImportSettings> importSettings{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    static constexpr std::size_t kOmitted_digest = 2;
    static constexpr std::size_t kOmitted_path = 3;
    static constexpr std::size_t kOmitted_size = 4;
    static constexpr std::size_t kOmitted_dependencies = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGameAsset&) const = default;
};

struct NativeGameInputAction {
    std::string id{};
    std::vector<std::string> bindings = {};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_bindings = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameInputAction&) const = default;
};

struct NativeGameFixedCamera {
    std::array<double, 3> position = std::array<double, 3>{6.0, 5.0, 8.0};
    std::array<double, 3> target = std::array<double, 3>{0.0, 0.0, 0.0};
    double fov = 60.0;
    std::optional<std::array<double, 3>> up{};
    std::optional<double> near{};
    std::optional<double> far{};
    static constexpr std::size_t kOmitted_position = 0;
    static constexpr std::size_t kOmitted_target = 1;
    static constexpr std::size_t kOmitted_fov = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameFixedCamera&) const = default;
};

struct NativeGameFirstPersonCamera {
    std::string kind{};
    std::string targetId{};
    std::array<double, 3> offset = std::array<double, 3>{0.0, 0.65, 0.0};
    double yaw = 0.0;
    double pitch = 0.0;
    double sensitivity = 0.002;
    double minPitch = -1.3;
    double maxPitch = 1.3;
    double fov = 78.0;
    double near = 0.03;
    double far = 160.0;
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_targetId = 1;
    static constexpr std::size_t kOmitted_offset = 2;
    static constexpr std::size_t kOmitted_yaw = 3;
    static constexpr std::size_t kOmitted_pitch = 4;
    static constexpr std::size_t kOmitted_sensitivity = 5;
    static constexpr std::size_t kOmitted_minPitch = 6;
    static constexpr std::size_t kOmitted_maxPitch = 7;
    static constexpr std::size_t kOmitted_fov = 8;
    static constexpr std::size_t kOmitted_near = 9;
    static constexpr std::size_t kOmitted_far = 10;
    std::bitset<11> omittedFields_{};

    bool operator==(const NativeGameFirstPersonCamera&) const = default;
};

using NativeGameCamera = std::variant<NativeGameFixedCamera, NativeGameFirstPersonCamera, OpaqueJson>;

struct NativeGamePresentation {
    double aspectRatio{};
    double hudWidth{};
    double hudHeight{};
    static constexpr std::size_t kOmitted_aspectRatio = 0;
    static constexpr std::size_t kOmitted_hudWidth = 1;
    static constexpr std::size_t kOmitted_hudHeight = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGamePresentation&) const = default;
};

struct NativeGameUiTreeNodesItemPanelAnchor {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameUiTreeNodesItemPanelAnchor&) const = default;
};

struct NativeGameUiTreeNodesItemPanelOffset {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameUiTreeNodesItemPanelOffset&) const = default;
};

struct NativeGameUiTreeNodesItemPanel {
    std::string kind{};
    std::string id{};
    std::optional<std::string> parent{};
    std::optional<NativeGameUiTreeNodesItemPanelAnchor> anchor{};
    std::optional<NativeGameUiTreeNodesItemPanelAnchor> pivot{};
    std::optional<NativeGameUiTreeNodesItemPanelOffset> offset{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<bool> visible{};
    std::optional<double> opacity{};
    std::optional<std::string> color{};
    std::optional<double> cornerRadius{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_id = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameUiTreeNodesItemPanel&) const = default;
};

struct NativeGameUiTreeNodesItemText {
    std::string kind{};
    std::string id{};
    std::optional<std::string> parent{};
    std::optional<NativeGameUiTreeNodesItemPanelAnchor> anchor{};
    std::optional<NativeGameUiTreeNodesItemPanelAnchor> pivot{};
    std::optional<NativeGameUiTreeNodesItemPanelOffset> offset{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<bool> visible{};
    std::optional<double> opacity{};
    std::optional<double> size{};
    std::optional<std::string> color{};
    std::optional<std::string> fontId{};
    std::string text{};
    std::optional<NativeGameUiTreeNodesItemTextAlign> align{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_text = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameUiTreeNodesItemText&) const = default;
};

struct NativeGameUiTreeNodesItemBar {
    std::string kind{};
    std::string id{};
    std::optional<std::string> parent{};
    std::optional<NativeGameUiTreeNodesItemPanelAnchor> anchor{};
    std::optional<NativeGameUiTreeNodesItemPanelAnchor> pivot{};
    std::optional<NativeGameUiTreeNodesItemPanelOffset> offset{};
    std::optional<double> width{};
    std::optional<double> height{};
    std::optional<bool> visible{};
    std::optional<double> opacity{};
    std::optional<double> value{};
    std::optional<double> max{};
    std::optional<std::string> color{};
    std::optional<std::string> background{};
    std::optional<NativeGameUiTreeNodesItemBarDirection> direction{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_id = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameUiTreeNodesItemBar&) const = default;
};

using NativeGameUiTreeNodesItem = std::variant<NativeGameUiTreeNodesItemPanel, NativeGameUiTreeNodesItemText, NativeGameUiTreeNodesItemBar, OpaqueJson>;

struct NativeGameUiTree {
    std::optional<bool> safeArea{};
    std::vector<NativeGameUiTreeNodesItem> nodes{};
    static constexpr std::size_t kOmitted_nodes = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameUiTree&) const = default;
};

struct NativeGameHudWidgetText {
    std::string kind{};
    std::string id{};
    std::array<double, 4> bounds{};
    std::string text{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_bounds = 2;
    static constexpr std::size_t kOmitted_text = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameHudWidgetText&) const = default;
};

struct NativeGameHudWidgetButton {
    std::string kind{};
    std::string id{};
    std::array<double, 4> bounds{};
    std::string text{};
    std::string action{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_id = 1;
    static constexpr std::size_t kOmitted_bounds = 2;
    static constexpr std::size_t kOmitted_text = 3;
    static constexpr std::size_t kOmitted_action = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGameHudWidgetButton&) const = default;
};

using NativeGameHudWidget = std::variant<NativeGameHudWidgetText, NativeGameHudWidgetButton, OpaqueJson>;

struct NativeGameMultiplayerConfig {
    bool enabled = false;
    int64_t maxPlayers = 4;
    std::optional<int64_t> tickRate{};
    int64_t snapshotRate = 20;
    double reconnectGraceSeconds = 30.0;
    std::optional<std::string> endpoint{};
    static constexpr std::size_t kOmitted_enabled = 0;
    static constexpr std::size_t kOmitted_maxPlayers = 1;
    static constexpr std::size_t kOmitted_snapshotRate = 2;
    static constexpr std::size_t kOmitted_reconnectGraceSeconds = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameMultiplayerConfig&) const = default;
};

struct NativeGamePhysicsMaterial {
    std::string id{};
    double friction = 0.5;
    double restitution = 0.0;
    std::optional<double> linearDamping{};
    std::optional<double> angularDamping{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_friction = 1;
    static constexpr std::size_t kOmitted_restitution = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGamePhysicsMaterial&) const = default;
};

struct NativeGameTouchButtonPosition {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameTouchButtonPosition&) const = default;
};

struct NativeGameTouchButton {
    std::string action{};
    std::string label{};
    std::optional<NativeGameTouchButtonPosition> position{};
    static constexpr std::size_t kOmitted_action = 0;
    static constexpr std::size_t kOmitted_label = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameTouchButton&) const = default;
};

struct NativeGameTouchControls {
    std::optional<bool> enabled{};
    std::optional<NativeGameTouchControlsLayout> layout{};
    std::optional<double> deadzone{};
    std::optional<double> lookSensitivity{};
    std::optional<std::vector<NativeGameTouchButton>> buttons{};

    bool operator==(const NativeGameTouchControls&) const = default;
};

struct NativeGame3dDocument {
    int64_t schemaVersion{};
    std::string engine{};
    std::string dimension{};
    std::string id{};
    std::string title{};
    int64_t revision = 0;
    std::string initialSceneId{};
    std::optional<std::array<double, 3>> gravity{};
    std::vector<NativeGameScene> scenes{};
    std::vector<NativeGamePrefab> prefabs = {};
    std::vector<NativeGameScript> scripts = {};
    std::vector<NativeGameAsset> assets = {};
    std::vector<NativeGameInputAction> inputActions = {};
    std::optional<NativeGameCamera> camera{};
    std::optional<NativeGamePresentation> presentation{};
    std::optional<NativeGameUiTree> ui{};
    std::vector<NativeGameHudWidget> hud = {};
    std::optional<NativeGameMultiplayerConfig> multiplayer{};
    std::optional<std::vector<NativeGamePhysicsMaterial>> physicsMaterials{};
    std::optional<NativeGameTouchControls> touchControls{};
    static constexpr std::size_t kOmitted_schemaVersion = 0;
    static constexpr std::size_t kOmitted_engine = 1;
    static constexpr std::size_t kOmitted_dimension = 2;
    static constexpr std::size_t kOmitted_id = 3;
    static constexpr std::size_t kOmitted_title = 4;
    static constexpr std::size_t kOmitted_revision = 5;
    static constexpr std::size_t kOmitted_initialSceneId = 6;
    static constexpr std::size_t kOmitted_scenes = 7;
    static constexpr std::size_t kOmitted_prefabs = 8;
    static constexpr std::size_t kOmitted_scripts = 9;
    static constexpr std::size_t kOmitted_assets = 10;
    static constexpr std::size_t kOmitted_inputActions = 11;
    static constexpr std::size_t kOmitted_hud = 12;
    std::bitset<13> omittedFields_{};

    bool operator==(const NativeGame3dDocument&) const = default;
};

struct NativeGame2dTransform {
    double x = 0.0;
    double y = 0.0;
    double rotation = 0.0;
    double scaleX = 1.0;
    double scaleY = 1.0;
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    static constexpr std::size_t kOmitted_rotation = 2;
    static constexpr std::size_t kOmitted_scaleX = 3;
    static constexpr std::size_t kOmitted_scaleY = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGame2dTransform&) const = default;
};

struct NativeGame2dPrefabOverride {
    std::string entityId{};
    std::optional<std::string> name{};
    std::optional<NativeGame2dTransform> transform{};
    std::optional<std::map<std::string, OpaqueJson>> props{};
    std::optional<std::vector<NativeGameBehavior>> behaviors{};
    std::optional<std::vector<std::string>> assetIds{};
    static constexpr std::size_t kOmitted_entityId = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGame2dPrefabOverride&) const = default;
};

struct NativeGame2dEntityBody2dVelocity {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dEntityBody2dVelocity&) const = default;
};

struct NativeGame2dEntityBody2d {
    NativeGame2dEntityBody2dType type{};
    NativeGame2dEntityBody2dVelocity velocity{};
    std::optional<double> gravityScale{};
    static constexpr std::size_t kOmitted_type = 0;
    static constexpr std::size_t kOmitted_velocity = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dEntityBody2d&) const = default;
};

struct NativeGame2dEntityCollider2d {
    double width{};
    double height{};
    bool sensor = false;
    int64_t category = 1;
    int64_t mask = 4294967295;
    std::optional<bool> oneWay{};
    static constexpr std::size_t kOmitted_width = 0;
    static constexpr std::size_t kOmitted_height = 1;
    static constexpr std::size_t kOmitted_sensor = 2;
    static constexpr std::size_t kOmitted_category = 3;
    static constexpr std::size_t kOmitted_mask = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGame2dEntityCollider2d&) const = default;
};

struct NativeGame2dEntitySpriteFrame {
    int64_t x{};
    int64_t y{};
    int64_t width{};
    int64_t height{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    static constexpr std::size_t kOmitted_width = 2;
    static constexpr std::size_t kOmitted_height = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGame2dEntitySpriteFrame&) const = default;
};

struct NativeGame2dEntitySprite {
    std::string assetId{};
    double width{};
    double height{};
    int64_t layer = 0;
    std::optional<NativeGame2dEntitySpriteFrame> frame{};
    std::optional<std::string> tint{};
    std::optional<double> opacity{};
    std::optional<NativeGame2dEntitySpriteBlend> blend{};
    std::optional<bool> unlit{};
    std::optional<bool> flipX{};
    std::optional<NativeGame2dEntitySpriteFaceMotion> faceMotion{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_width = 1;
    static constexpr std::size_t kOmitted_height = 2;
    static constexpr std::size_t kOmitted_layer = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGame2dEntitySprite&) const = default;
};

struct NativeGame2dEntityAnimatorClipsValue {
    std::vector<NativeGame2dEntitySpriteFrame> frames{};
    int64_t ticksPerFrame{};
    bool loop = true;
    static constexpr std::size_t kOmitted_frames = 0;
    static constexpr std::size_t kOmitted_ticksPerFrame = 1;
    static constexpr std::size_t kOmitted_loop = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dEntityAnimatorClipsValue&) const = default;
};

struct NativeGame2dEntityAnimator {
    std::vector<NativeGame2dEntitySpriteFrame> frames{};
    int64_t ticksPerFrame{};
    bool loop = true;
    std::optional<std::map<std::string, NativeGame2dEntityAnimatorClipsValue>> clips{};
    static constexpr std::size_t kOmitted_frames = 0;
    static constexpr std::size_t kOmitted_ticksPerFrame = 1;
    static constexpr std::size_t kOmitted_loop = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dEntityAnimator&) const = default;
};

struct NativeGame2dEntityTilemapTilesItem {
    double x{};
    double y{};
    double width{};
    double height{};
    std::optional<NativeGame2dEntitySpriteFrame> frame{};
    std::optional<bool> solid{};
    std::optional<bool> oneWay{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    static constexpr std::size_t kOmitted_width = 2;
    static constexpr std::size_t kOmitted_height = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGame2dEntityTilemapTilesItem&) const = default;
};

struct NativeGame2dEntityTilemap {
    std::string assetId{};
    std::vector<NativeGame2dEntityTilemapTilesItem> tiles{};
    int64_t layer = 0;
    std::optional<bool> solid{};
    std::optional<int64_t> category{};
    std::optional<int64_t> mask{};
    static constexpr std::size_t kOmitted_assetId = 0;
    static constexpr std::size_t kOmitted_tiles = 1;
    static constexpr std::size_t kOmitted_layer = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dEntityTilemap&) const = default;
};

struct NativeGame2dEntityCamera2d {
    double zoom = 1.0;
    double width{};
    double height{};
    static constexpr std::size_t kOmitted_zoom = 0;
    static constexpr std::size_t kOmitted_width = 1;
    static constexpr std::size_t kOmitted_height = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dEntityCamera2d&) const = default;
};

struct NativeGame2dEntityLight2d {
    std::string color{};
    double intensity{};
    double radius{};
    double falloff = 1.0;
    std::optional<NativeGame2dEntityBody2dVelocity> offset{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_intensity = 1;
    static constexpr std::size_t kOmitted_radius = 2;
    static constexpr std::size_t kOmitted_falloff = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGame2dEntityLight2d&) const = default;
};

struct NativeGame2dEntity {
    std::string id{};
    std::string name = std::string("Entity");
    std::optional<std::string> parentId{};
    std::optional<std::string> prefabId{};
    std::vector<NativeGame2dPrefabOverride> prefabOverrides = {};
    NativeGame2dTransform transform{};
    std::optional<NativeGame2dEntityBody2d> body2d{};
    std::optional<NativeGame2dEntityCollider2d> collider2d{};
    std::optional<NativeGame2dEntitySprite> sprite{};
    std::optional<NativeGame2dEntityAnimator> animator{};
    std::optional<NativeGame2dEntityTilemap> tilemap{};
    std::optional<NativeGame2dEntityCamera2d> camera2d{};
    std::optional<NativeGame2dEntityLight2d> light2d{};
    std::optional<NativeGameGameplay> gameplay{};
    std::optional<NativeGamePlayerSpawn> playerSpawn{};
    std::optional<NativeGameReplication> replication{};
    std::map<std::string, OpaqueJson> props = {};
    std::vector<std::string> assetIds = {};
    std::vector<NativeGameBehavior> behaviors = {};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_prefabOverrides = 2;
    static constexpr std::size_t kOmitted_transform = 3;
    static constexpr std::size_t kOmitted_props = 4;
    static constexpr std::size_t kOmitted_assetIds = 5;
    static constexpr std::size_t kOmitted_behaviors = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const NativeGame2dEntity&) const = default;
};

struct NativeGame2dVector {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dVector&) const = default;
};

struct NativeGame2dSceneLightingAmbient {
    std::string color{};
    double intensity{};
    static constexpr std::size_t kOmitted_color = 0;
    static constexpr std::size_t kOmitted_intensity = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dSceneLightingAmbient&) const = default;
};

struct NativeGame2dSceneLightingPointsItem {
    double x{};
    double y{};
    std::string color{};
    double intensity{};
    double radius{};
    double falloff{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    static constexpr std::size_t kOmitted_color = 2;
    static constexpr std::size_t kOmitted_intensity = 3;
    static constexpr std::size_t kOmitted_radius = 4;
    static constexpr std::size_t kOmitted_falloff = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGame2dSceneLightingPointsItem&) const = default;
};

struct NativeGame2dSceneLighting {
    std::optional<bool> required{};
    NativeGame2dSceneLightingAmbient ambient{};
    std::vector<NativeGame2dSceneLightingPointsItem> points{};
    static constexpr std::size_t kOmitted_ambient = 0;
    static constexpr std::size_t kOmitted_points = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dSceneLighting&) const = default;
};

struct NativeGame2dSceneBackgroundsItemParallax {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dSceneBackgroundsItemParallax&) const = default;
};

struct NativeGame2dSceneBackgroundsItem {
    std::string id{};
    std::string assetId{};
    double width{};
    double height{};
    int64_t layer = -100;
    NativeGame2dEntityBody2dVelocity origin{};
    NativeGame2dSceneBackgroundsItemParallax parallax{};
    NativeGame2dEntityBody2dVelocity scrollRate{};
    NativeGame2dSceneBackgroundsItemMode mode = NativeGame2dSceneBackgroundsItemMode::Repeat;
    std::optional<NativeGame2dEntitySpriteFrame> frame{};
    std::optional<NativeGame2dSceneBackgroundsItemSampling> sampling{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_assetId = 1;
    static constexpr std::size_t kOmitted_width = 2;
    static constexpr std::size_t kOmitted_height = 3;
    static constexpr std::size_t kOmitted_layer = 4;
    static constexpr std::size_t kOmitted_origin = 5;
    static constexpr std::size_t kOmitted_parallax = 6;
    static constexpr std::size_t kOmitted_scrollRate = 7;
    static constexpr std::size_t kOmitted_mode = 8;
    std::bitset<9> omittedFields_{};

    bool operator==(const NativeGame2dSceneBackgroundsItem&) const = default;
};

struct NativeGame2dScene {
    std::string id{};
    std::string name = std::string("Scene");
    std::vector<NativeGame2dEntity> entities = {};
    std::optional<NativeGame2dVector> gravity{};
    std::optional<NativeGame2dSceneLighting> lighting{};
    std::optional<std::vector<NativeGame2dSceneBackgroundsItem>> backgrounds{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_entities = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dScene&) const = default;
};

struct NativeGame2dPrefab {
    std::string id{};
    std::string name = std::string("Prefab");
    std::vector<NativeGame2dEntity> entities{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_entities = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dPrefab&) const = default;
};

struct NativeGame2dAssetPivot {
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_x = 0;
    static constexpr std::size_t kOmitted_y = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dAssetPivot&) const = default;
};

struct NativeGame2dAssetTrim {
    int64_t sourceWidth{};
    int64_t sourceHeight{};
    int64_t x{};
    int64_t y{};
    static constexpr std::size_t kOmitted_sourceWidth = 0;
    static constexpr std::size_t kOmitted_sourceHeight = 1;
    static constexpr std::size_t kOmitted_x = 2;
    static constexpr std::size_t kOmitted_y = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGame2dAssetTrim&) const = default;
};

struct NativeGame2dAsset {
    std::string id{};
    NativeGameAssetKind kind{};
    std::string digest{};
    std::string path{};
    int64_t size{};
    std::vector<std::string> dependencies = {};
    std::optional<NativeGameAssetImportSettings> importSettings{};
    std::optional<NativeGame2dAssetSampling> sampling{};
    std::optional<NativeGame2dAssetPivot> pivot{};
    std::optional<NativeGame2dAssetTrim> trim{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_kind = 1;
    static constexpr std::size_t kOmitted_digest = 2;
    static constexpr std::size_t kOmitted_path = 3;
    static constexpr std::size_t kOmitted_size = 4;
    static constexpr std::size_t kOmitted_dependencies = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGame2dAsset&) const = default;
};

struct NativeGame2dDocument {
    int64_t schemaVersion{};
    std::string engine{};
    std::string dimension{};
    std::string id{};
    std::string title{};
    int64_t revision = 0;
    std::string initialSceneId{};
    std::vector<NativeGame2dScene> scenes{};
    std::vector<NativeGame2dPrefab> prefabs = {};
    std::vector<NativeGameScript> scripts = {};
    std::vector<NativeGame2dAsset> assets = {};
    std::vector<NativeGameInputAction> inputActions = {};
    std::vector<NativeGameHudWidget> hud = {};
    std::optional<NativeGameMultiplayerConfig> multiplayer{};
    std::optional<NativeGameTouchControls> touchControls{};
    NativeGame2dVector gravity{};
    std::optional<std::string> healthEntityId{};
    std::optional<NativeGame2dEntityCamera2d> camera2d{};
    std::optional<NativeGame2dSceneLighting> lighting{};
    std::vector<NativeGame2dSceneBackgroundsItem> backgrounds = {};
    static constexpr std::size_t kOmitted_schemaVersion = 0;
    static constexpr std::size_t kOmitted_engine = 1;
    static constexpr std::size_t kOmitted_dimension = 2;
    static constexpr std::size_t kOmitted_id = 3;
    static constexpr std::size_t kOmitted_title = 4;
    static constexpr std::size_t kOmitted_revision = 5;
    static constexpr std::size_t kOmitted_initialSceneId = 6;
    static constexpr std::size_t kOmitted_scenes = 7;
    static constexpr std::size_t kOmitted_prefabs = 8;
    static constexpr std::size_t kOmitted_scripts = 9;
    static constexpr std::size_t kOmitted_assets = 10;
    static constexpr std::size_t kOmitted_inputActions = 11;
    static constexpr std::size_t kOmitted_hud = 12;
    static constexpr std::size_t kOmitted_gravity = 13;
    static constexpr std::size_t kOmitted_backgrounds = 14;
    std::bitset<15> omittedFields_{};

    bool operator==(const NativeGame2dDocument&) const = default;
};

using NativeGameDocument = std::variant<NativeGame3dDocument, NativeGame2dDocument, OpaqueJson>;

struct NativeGameScriptCommandSpawn {
    std::string kind{};
    NativeGameEntity entity{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_entity = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandSpawn&) const = default;
};

struct NativeGameScriptCommandDespawn {
    std::string kind{};
    std::optional<std::string> entityId{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameScriptCommandDespawn&) const = default;
};

struct NativeGameScriptCommandSetPosition {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 3> position{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_position = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandSetPosition&) const = default;
};

struct NativeGameScriptCommandSetVelocity {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 3> velocity{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_velocity = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandSetVelocity&) const = default;
};

struct NativeGameScriptCommandApplyImpulse {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 3> impulse{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_impulse = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandApplyImpulse&) const = default;
};

struct NativeGameScriptCommandMove {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 3> direction{};
    std::optional<bool> jump{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_direction = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandMove&) const = default;
};

struct NativeGameScriptCommandEmit {
    std::string kind{};
    std::string name{};
    std::optional<OpaqueJson> data{};
    std::optional<std::string> entityId{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_name = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandEmit&) const = default;
};

struct NativeGameScriptCommandQuery {
    std::string kind{};
    std::string queryId{};
    std::array<double, 3> origin{};
    std::array<double, 3> direction{};
    double maxDistance{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_queryId = 1;
    static constexpr std::size_t kOmitted_origin = 2;
    static constexpr std::size_t kOmitted_direction = 3;
    static constexpr std::size_t kOmitted_maxDistance = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGameScriptCommandQuery&) const = default;
};

struct NativeGameScriptCommandScore {
    std::string kind{};
    double amount{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_amount = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandScore&) const = default;
};

struct NativeGameScriptCommandHealth {
    std::string kind{};
    std::optional<std::string> entityId{};
    double amount{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_amount = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandHealth&) const = default;
};

struct NativeGameScriptCommandTransition {
    std::string kind{};
    std::string sceneId{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_sceneId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandTransition&) const = default;
};

struct NativeGameScriptCommandAudio {
    std::string kind{};
    std::optional<std::string> id{};
    std::string assetId{};
    std::optional<std::string> entityId{};
    double volume = 1.0;
    bool loop = false;
    std::string bus = std::string("sfx");
    bool music = false;
    std::optional<std::array<double, 3>> position{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_assetId = 1;
    static constexpr std::size_t kOmitted_volume = 2;
    static constexpr std::size_t kOmitted_loop = 3;
    static constexpr std::size_t kOmitted_bus = 4;
    static constexpr std::size_t kOmitted_music = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGameScriptCommandAudio&) const = default;
};

struct NativeGameScriptCommandStopAudio {
    std::string kind{};
    std::string voiceId{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_voiceId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandStopAudio&) const = default;
};

struct NativeGameScriptCommandParticles {
    std::string kind{};
    std::optional<std::string> entityId{};
    int64_t count{};
    std::optional<std::array<double, 3>> position{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_count = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandParticles&) const = default;
};

struct NativeSaveCommand {
    std::string kind{};
    NativeSaveScope scope = NativeSaveScope::Progress;
    std::string slot{};
    std::map<std::string, OpaqueJson> data{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_scope = 1;
    static constexpr std::size_t kOmitted_slot = 2;
    static constexpr std::size_t kOmitted_data = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeSaveCommand&) const = default;
};

struct NativeLoadCommand {
    std::string kind{};
    NativeSaveScope scope = NativeSaveScope::Progress;
    std::string slot{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_scope = 1;
    static constexpr std::size_t kOmitted_slot = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeLoadCommand&) const = default;
};

struct NativeGameScriptCommandUi {
    std::string kind{};
    std::string id{};
    std::optional<std::string> text{};
    std::optional<double> value{};
    std::optional<double> max{};
    std::optional<bool> visible{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_id = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandUi&) const = default;
};

struct NativeGameScriptCommandEmitParticles {
    std::string kind{};
    std::optional<std::string> emitter{};
    std::optional<int64_t> count{};
    std::optional<std::string> entityId{};
    static constexpr std::size_t kOmitted_kind = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameScriptCommandEmitParticles&) const = default;
};

struct NativeGameScriptCommandSetVisual {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 4> rotation{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_rotation = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandSetVisual&) const = default;
};

using NativeGameScriptCommand = std::variant<NativeGameScriptCommandSpawn, NativeGameScriptCommandDespawn, NativeGameScriptCommandSetPosition, NativeGameScriptCommandSetVelocity, NativeGameScriptCommandApplyImpulse, NativeGameScriptCommandMove, NativeGameScriptCommandEmit, NativeGameScriptCommandQuery, NativeGameScriptCommandScore, NativeGameScriptCommandHealth, NativeGameScriptCommandTransition, NativeGameScriptCommandAudio, NativeGameScriptCommandStopAudio, NativeGameScriptCommandParticles, NativeSaveCommand, NativeLoadCommand, NativeGameScriptCommandUi, NativeGameScriptCommandEmitParticles, NativeGameScriptCommandSetVisual, OpaqueJson>;

struct NativeGame2dScriptCommandSpawn {
    std::string kind{};
    NativeGame2dEntity entity{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_entity = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandSpawn&) const = default;
};

struct NativeGame2dScriptCommandPlayAnimation {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::string clip{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_clip = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandPlayAnimation&) const = default;
};

struct NativeGame2dVisualOverride {
    std::optional<NativeGame2dEntitySpriteFrame> frame{};
    std::optional<std::string> tint{};
    std::optional<double> opacity{};
    std::optional<bool> flipX{};
    std::optional<double> rotation{};
    std::optional<double> scaleX{};
    std::optional<double> scaleY{};

    bool operator==(const NativeGame2dVisualOverride&) const = default;
};

struct NativeGame2dScriptCommandSetVisual {
    std::string kind{};
    std::optional<std::string> entityId{};
    NativeGame2dVisualOverride visual{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_visual = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandSetVisual&) const = default;
};

struct NativeGame2dScriptCommandSetPosition {
    std::string kind{};
    std::optional<std::string> entityId{};
    NativeGame2dVector position{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_position = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandSetPosition&) const = default;
};

struct NativeGame2dScriptCommandSetVelocity {
    std::string kind{};
    std::optional<std::string> entityId{};
    NativeGame2dVector velocity{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_velocity = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandSetVelocity&) const = default;
};

struct NativeGame2dScriptCommandMove {
    std::string kind{};
    std::optional<std::string> entityId{};
    NativeGame2dVector direction{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_direction = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandMove&) const = default;
};

struct NativeGame2dScriptCommandQuery {
    std::string kind{};
    std::string queryId{};
    NativeGame2dVector origin{};
    NativeGame2dVector direction{};
    double maxDistance{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_queryId = 1;
    static constexpr std::size_t kOmitted_origin = 2;
    static constexpr std::size_t kOmitted_direction = 3;
    static constexpr std::size_t kOmitted_maxDistance = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandQuery&) const = default;
};

struct NativeGame2dScriptCommandAudio {
    std::string kind{};
    std::optional<std::string> id{};
    std::string assetId{};
    std::optional<std::string> entityId{};
    double volume = 1.0;
    bool loop = false;
    std::string bus = std::string("sfx");
    bool music = false;
    std::optional<NativeGame2dVector> position{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_assetId = 1;
    static constexpr std::size_t kOmitted_volume = 2;
    static constexpr std::size_t kOmitted_loop = 3;
    static constexpr std::size_t kOmitted_bus = 4;
    static constexpr std::size_t kOmitted_music = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandAudio&) const = default;
};

struct NativeGame2dScriptCommandParticles {
    std::string kind{};
    std::optional<std::string> entityId{};
    int64_t count{};
    std::optional<NativeGame2dVector> position{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_count = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandParticles&) const = default;
};

using NativeGame2dScriptCommand = std::variant<NativeGameScriptCommandDespawn, NativeGameScriptCommandEmit, NativeGameScriptCommandScore, NativeGameScriptCommandHealth, NativeGameScriptCommandTransition, NativeGameScriptCommandStopAudio, NativeGame2dScriptCommandSpawn, NativeGame2dScriptCommandPlayAnimation, NativeGame2dScriptCommandSetVisual, NativeGame2dScriptCommandSetPosition, NativeGame2dScriptCommandSetVelocity, NativeGame2dScriptCommandMove, NativeGame2dScriptCommandQuery, NativeGame2dScriptCommandAudio, NativeGame2dScriptCommandParticles, NativeSaveCommand, NativeLoadCommand, OpaqueJson>;

struct NativeGameOperationAddScene {
    std::string kind{};
    NativeGameScene scene{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_scene = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationAddScene&) const = default;
};

struct NativeGameOperationRemoveScene {
    std::string kind{};
    std::string sceneId{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_sceneId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationRemoveScene&) const = default;
};

struct NativeGameOperationAddEntity {
    std::string kind{};
    std::string sceneId{};
    NativeGameEntity entity{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_sceneId = 1;
    static constexpr std::size_t kOmitted_entity = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameOperationAddEntity&) const = default;
};

struct NativeGameOperationUpdateEntity {
    std::string kind{};
    std::string sceneId{};
    NativeGameEntity entity{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_sceneId = 1;
    static constexpr std::size_t kOmitted_entity = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameOperationUpdateEntity&) const = default;
};

struct NativeGameOperationRemoveEntity {
    std::string kind{};
    std::string sceneId{};
    std::string entityId{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_sceneId = 1;
    static constexpr std::size_t kOmitted_entityId = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameOperationRemoveEntity&) const = default;
};

struct NativeGameOperationCloneEntity {
    std::string kind{};
    std::string sceneId{};
    std::string entityId{};
    std::string newId{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_sceneId = 1;
    static constexpr std::size_t kOmitted_entityId = 2;
    static constexpr std::size_t kOmitted_newId = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameOperationCloneEntity&) const = default;
};

struct NativeGameOperationAddPrefab {
    std::string kind{};
    NativeGamePrefab prefab{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_prefab = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationAddPrefab&) const = default;
};

struct NativeGameOperationRemovePrefab {
    std::string kind{};
    std::string prefabId{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_prefabId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationRemovePrefab&) const = default;
};

struct NativeGameOperationSetScript {
    std::string kind{};
    NativeGameScript script{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_script = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationSetScript&) const = default;
};

struct NativeGameOperationRemoveScript {
    std::string kind{};
    std::string scriptId{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_scriptId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationRemoveScript&) const = default;
};

struct NativeGameOperationSetAsset {
    std::string kind{};
    NativeGameAsset asset{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_asset = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationSetAsset&) const = default;
};

struct NativeGameOperationRemoveAsset {
    std::string kind{};
    std::string assetId{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_assetId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationRemoveAsset&) const = default;
};

struct NativeGameOperationSetInputActions {
    std::string kind{};
    std::vector<NativeGameInputAction> inputActions{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_inputActions = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationSetInputActions&) const = default;
};

struct NativeGameOperationSetTitle {
    std::string kind{};
    std::string title{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_title = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationSetTitle&) const = default;
};

struct NativeGameOperationReplaceDocument {
    std::string kind{};
    NativeGame3dDocument document{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_document = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationReplaceDocument&) const = default;
};

using NativeGameOperation = std::variant<NativeGameOperationAddScene, NativeGameOperationRemoveScene, NativeGameOperationAddEntity, NativeGameOperationUpdateEntity, NativeGameOperationRemoveEntity, NativeGameOperationCloneEntity, NativeGameOperationAddPrefab, NativeGameOperationRemovePrefab, NativeGameOperationSetScript, NativeGameOperationRemoveScript, NativeGameOperationSetAsset, NativeGameOperationRemoveAsset, NativeGameOperationSetInputActions, NativeGameOperationSetTitle, NativeGameOperationReplaceDocument, OpaqueJson>;

struct NativeGameTransaction {
    std::string requestId{};
    int64_t expectedRevision{};
    std::vector<NativeGameOperation> operations{};
    static constexpr std::size_t kOmitted_requestId = 0;
    static constexpr std::size_t kOmitted_expectedRevision = 1;
    static constexpr std::size_t kOmitted_operations = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameTransaction&) const = default;
};

struct NativeGame2dOperationSetAsset {
    std::string kind{};
    NativeGame2dAsset asset{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_asset = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dOperationSetAsset&) const = default;
};

struct NativeGame2dOperationAddScene {
    std::string kind{};
    NativeGame2dScene scene{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_scene = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dOperationAddScene&) const = default;
};

struct NativeGame2dOperationAddEntity {
    std::string kind{};
    std::string sceneId{};
    NativeGame2dEntity entity{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_sceneId = 1;
    static constexpr std::size_t kOmitted_entity = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dOperationAddEntity&) const = default;
};

struct NativeGame2dOperationUpdateEntity {
    std::string kind{};
    std::string sceneId{};
    NativeGame2dEntity entity{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_sceneId = 1;
    static constexpr std::size_t kOmitted_entity = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dOperationUpdateEntity&) const = default;
};

struct NativeGame2dOperationAddPrefab {
    std::string kind{};
    NativeGame2dPrefab prefab{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_prefab = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dOperationAddPrefab&) const = default;
};

struct NativeGame2dOperationReplaceDocument {
    std::string kind{};
    NativeGame2dDocument document{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_document = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dOperationReplaceDocument&) const = default;
};

using NativeGame2dOperation = std::variant<NativeGame2dOperationSetAsset, NativeGameOperationRemoveScene, NativeGameOperationRemoveEntity, NativeGameOperationCloneEntity, NativeGameOperationRemovePrefab, NativeGameOperationSetScript, NativeGameOperationRemoveScript, NativeGameOperationRemoveAsset, NativeGameOperationSetInputActions, NativeGameOperationSetTitle, NativeGame2dOperationAddScene, NativeGame2dOperationAddEntity, NativeGame2dOperationUpdateEntity, NativeGame2dOperationAddPrefab, NativeGame2dOperationReplaceDocument, OpaqueJson>;

struct NativeGame2dTransaction {
    std::string requestId{};
    int64_t expectedRevision{};
    std::vector<NativeGame2dOperation> operations{};
    static constexpr std::size_t kOmitted_requestId = 0;
    static constexpr std::size_t kOmitted_expectedRevision = 1;
    static constexpr std::size_t kOmitted_operations = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dTransaction&) const = default;
};

struct NativeGameEventOption0 {
    std::string a{};
    std::string b{};
    bool sensor{};
    NativeGameEventOption0Phase phase{};
    std::optional<double> normalX{};
    std::optional<double> normalY{};
    static constexpr std::size_t kOmitted_a = 0;
    static constexpr std::size_t kOmitted_b = 1;
    static constexpr std::size_t kOmitted_sensor = 2;
    static constexpr std::size_t kOmitted_phase = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameEventOption0&) const = default;
};

struct NativeGameEventOption1 {
    std::string kind{};
    std::string name{};
    std::optional<OpaqueJson> data{};
    std::optional<std::string> entityId{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_name = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameEventOption1&) const = default;
};

struct NativeGameEventOption2 {
    std::string kind{};
    std::string entityId{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_entityId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameEventOption2&) const = default;
};

struct NativeGameEventOption3 {
    std::string kind{};
    std::string sceneId{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_sceneId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameEventOption3&) const = default;
};

using NativeGameEvent = std::variant<NativeGameEventOption0, NativeGameEventOption1, NativeGameEventOption2, NativeGameEventOption3, OpaqueJson>;

struct NativePresentationEventOption0 {
    int64_t generation{};
    int64_t tick{};
    std::string id{};
    std::optional<std::string> entityId{};
    std::string presentationType{};
    std::string kind{};
    std::optional<std::string> emitter{};
    std::optional<int64_t> count{};
    static constexpr std::size_t kOmitted_generation = 0;
    static constexpr std::size_t kOmitted_tick = 1;
    static constexpr std::size_t kOmitted_id = 2;
    static constexpr std::size_t kOmitted_presentationType = 3;
    static constexpr std::size_t kOmitted_kind = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const NativePresentationEventOption0&) const = default;
};

using NativePresentationEventOption1Position = std::variant<std::array<double, 3>, NativeGame2dVector, OpaqueJson>;

struct NativePresentationEventOption1 {
    int64_t generation{};
    int64_t tick{};
    std::string id{};
    std::optional<std::string> entityId{};
    std::string presentationType{};
    std::string kind{};
    std::string assetId{};
    double volume{};
    bool loop{};
    std::string bus{};
    bool music{};
    std::optional<NativePresentationEventOption1Position> position{};
    std::optional<int64_t> startTick{};
    static constexpr std::size_t kOmitted_generation = 0;
    static constexpr std::size_t kOmitted_tick = 1;
    static constexpr std::size_t kOmitted_id = 2;
    static constexpr std::size_t kOmitted_presentationType = 3;
    static constexpr std::size_t kOmitted_kind = 4;
    static constexpr std::size_t kOmitted_assetId = 5;
    static constexpr std::size_t kOmitted_volume = 6;
    static constexpr std::size_t kOmitted_loop = 7;
    static constexpr std::size_t kOmitted_bus = 8;
    static constexpr std::size_t kOmitted_music = 9;
    std::bitset<10> omittedFields_{};

    bool operator==(const NativePresentationEventOption1&) const = default;
};

struct NativePresentationEventOption2 {
    int64_t generation{};
    int64_t tick{};
    std::string id{};
    std::optional<std::string> entityId{};
    std::string presentationType{};
    std::string kind{};
    std::string voiceId{};
    static constexpr std::size_t kOmitted_generation = 0;
    static constexpr std::size_t kOmitted_tick = 1;
    static constexpr std::size_t kOmitted_id = 2;
    static constexpr std::size_t kOmitted_presentationType = 3;
    static constexpr std::size_t kOmitted_kind = 4;
    static constexpr std::size_t kOmitted_voiceId = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const NativePresentationEventOption2&) const = default;
};

struct NativePresentationEventOption3 {
    int64_t generation{};
    int64_t tick{};
    std::string id{};
    std::optional<std::string> entityId{};
    std::string presentationType{};
    std::string kind{};
    int64_t count{};
    std::optional<NativePresentationEventOption1Position> position{};
    static constexpr std::size_t kOmitted_generation = 0;
    static constexpr std::size_t kOmitted_tick = 1;
    static constexpr std::size_t kOmitted_id = 2;
    static constexpr std::size_t kOmitted_presentationType = 3;
    static constexpr std::size_t kOmitted_kind = 4;
    static constexpr std::size_t kOmitted_count = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const NativePresentationEventOption3&) const = default;
};

using NativePresentationEvent = std::variant<NativePresentationEventOption0, NativePresentationEventOption1, NativePresentationEventOption2, NativePresentationEventOption3, OpaqueJson>;

struct NativeSaveRequestSave {
    std::string kind{};
    NativeSaveScope scope = NativeSaveScope::Progress;
    std::string slot{};
    std::map<std::string, OpaqueJson> data{};
    int64_t generation{};
    int64_t tick{};
    int64_t sequence{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_scope = 1;
    static constexpr std::size_t kOmitted_slot = 2;
    static constexpr std::size_t kOmitted_data = 3;
    static constexpr std::size_t kOmitted_generation = 4;
    static constexpr std::size_t kOmitted_tick = 5;
    static constexpr std::size_t kOmitted_sequence = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const NativeSaveRequestSave&) const = default;
};

struct NativeSaveRequestLoad {
    std::string kind{};
    NativeSaveScope scope = NativeSaveScope::Progress;
    std::string slot{};
    int64_t generation{};
    int64_t tick{};
    int64_t sequence{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_scope = 1;
    static constexpr std::size_t kOmitted_slot = 2;
    static constexpr std::size_t kOmitted_generation = 3;
    static constexpr std::size_t kOmitted_tick = 4;
    static constexpr std::size_t kOmitted_sequence = 5;
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeSaveRequestLoad&) const = default;
};

using NativeSaveRequest = std::variant<NativeSaveRequestSave, NativeSaveRequestLoad, OpaqueJson>;

struct NativeFrame2DQueryResultsItem {
    std::string queryId{};
    std::string ownerId{};
    bool hit{};
    std::optional<std::string> entityId{};
    std::optional<double> fraction{};
    std::optional<NativePresentationEventOption1Position> position{};
    std::optional<std::array<double, 3>> normal{};
    static constexpr std::size_t kOmitted_queryId = 0;
    static constexpr std::size_t kOmitted_ownerId = 1;
    static constexpr std::size_t kOmitted_hit = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeFrame2DQueryResultsItem&) const = default;
};

struct NativeFrame2DLogsItem {
    std::string entityId{};
    std::string behaviorId{};
    int64_t tick{};
    std::string message{};
    static constexpr std::size_t kOmitted_entityId = 0;
    static constexpr std::size_t kOmitted_behaviorId = 1;
    static constexpr std::size_t kOmitted_tick = 2;
    static constexpr std::size_t kOmitted_message = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeFrame2DLogsItem&) const = default;
};

struct NativeFrameEntity2DTouching {
    bool up{};
    bool down{};
    bool left{};
    bool right{};
    static constexpr std::size_t kOmitted_up = 0;
    static constexpr std::size_t kOmitted_down = 1;
    static constexpr std::size_t kOmitted_left = 2;
    static constexpr std::size_t kOmitted_right = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeFrameEntity2DTouching&) const = default;
};

struct NativeFrameEntity2D {
    std::string id{};
    std::string name = std::string("Entity");
    std::optional<std::string> parentId{};
    std::optional<std::string> prefabId{};
    std::vector<NativeGame2dPrefabOverride> prefabOverrides = {};
    NativeGame2dTransform transform{};
    std::optional<NativeGame2dEntityBody2d> body2d{};
    std::optional<NativeGame2dEntityCollider2d> collider2d{};
    std::optional<NativeGame2dEntitySprite> sprite{};
    std::optional<NativeGame2dEntityAnimator> animator{};
    std::optional<NativeGame2dEntityTilemap> tilemap{};
    std::optional<NativeGame2dEntityCamera2d> camera2d{};
    std::optional<NativeGame2dEntityLight2d> light2d{};
    std::optional<NativeGameGameplay> gameplay{};
    std::optional<NativeGamePlayerSpawn> playerSpawn{};
    std::optional<NativeGameReplication> replication{};
    std::map<std::string, OpaqueJson> props = {};
    std::vector<std::string> assetIds = {};
    std::vector<NativeGameBehavior> behaviors = {};
    std::optional<bool> grounded{};
    std::optional<int64_t> runtimeAge{};
    std::optional<int64_t> spawnTick{};
    std::optional<NativeGame2dVector> velocity{};
    std::optional<NativeFrameEntity2DTouching> touching{};
    std::optional<std::string> animation{};
    std::optional<int64_t> animationTick{};
    std::optional<NativeGame2dVisualOverride> visualOverride{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_prefabOverrides = 2;
    static constexpr std::size_t kOmitted_transform = 3;
    static constexpr std::size_t kOmitted_props = 4;
    static constexpr std::size_t kOmitted_assetIds = 5;
    static constexpr std::size_t kOmitted_behaviors = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const NativeFrameEntity2D&) const = default;
};

struct NativeFrame2DCamera {
    double zoom = 1.0;
    double width{};
    double height{};
    double x{};
    double y{};
    static constexpr std::size_t kOmitted_zoom = 0;
    static constexpr std::size_t kOmitted_width = 1;
    static constexpr std::size_t kOmitted_height = 2;
    static constexpr std::size_t kOmitted_x = 3;
    static constexpr std::size_t kOmitted_y = 4;
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeFrame2DCamera&) const = default;
};

struct NativeFrame2DLightingOption1 {

    bool operator==(const NativeFrame2DLightingOption1&) const = default;
};

using NativeFrame2DLighting = std::variant<NativeGame2dSceneLighting, NativeFrame2DLightingOption1, OpaqueJson>;

struct NativeFrame2D {
    int64_t tick{};
    int64_t generation{};
    std::string sceneId{};
    std::vector<NativeGameEvent> events{};
    std::vector<NativePresentationEvent> presentationEvents{};
    std::vector<NativeSaveRequest> hostRequests{};
    std::vector<NativeFrame2DQueryResultsItem> queryResults{};
    std::vector<NativePresentationEvent> music{};
    double score{};
    double health{};
    std::vector<NativeFrame2DLogsItem> logs{};
    std::vector<NativeGameHudWidget> hud{};
    std::string dimension{};
    std::map<std::string, int64_t> authoredOrder{};
    std::map<std::string, NativeGame2dTransform> worldTransforms{};
    std::vector<NativeFrameEntity2D> entities{};
    NativeFrame2DCamera camera{};
    NativeFrame2DLighting lighting{};
    std::vector<NativeGame2dSceneBackgroundsItem> backgrounds{};
    static constexpr std::size_t kOmitted_tick = 0;
    static constexpr std::size_t kOmitted_generation = 1;
    static constexpr std::size_t kOmitted_sceneId = 2;
    static constexpr std::size_t kOmitted_events = 3;
    static constexpr std::size_t kOmitted_presentationEvents = 4;
    static constexpr std::size_t kOmitted_hostRequests = 5;
    static constexpr std::size_t kOmitted_queryResults = 6;
    static constexpr std::size_t kOmitted_music = 7;
    static constexpr std::size_t kOmitted_score = 8;
    static constexpr std::size_t kOmitted_health = 9;
    static constexpr std::size_t kOmitted_logs = 10;
    static constexpr std::size_t kOmitted_hud = 11;
    static constexpr std::size_t kOmitted_dimension = 12;
    static constexpr std::size_t kOmitted_authoredOrder = 13;
    static constexpr std::size_t kOmitted_worldTransforms = 14;
    static constexpr std::size_t kOmitted_entities = 15;
    static constexpr std::size_t kOmitted_camera = 16;
    static constexpr std::size_t kOmitted_lighting = 17;
    static constexpr std::size_t kOmitted_backgrounds = 18;
    std::bitset<19> omittedFields_{};

    bool operator==(const NativeFrame2D&) const = default;
};

struct NativeGameUiFrameInsets {
    double top{};
    double right{};
    double bottom{};
    double left{};
    static constexpr std::size_t kOmitted_top = 0;
    static constexpr std::size_t kOmitted_right = 1;
    static constexpr std::size_t kOmitted_bottom = 2;
    static constexpr std::size_t kOmitted_left = 3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameUiFrameInsets&) const = default;
};

struct NativeGameUiFrame {
    bool safeArea{};
    bool focusNavigation{};
    std::vector<NativeGameUiTreeNodesItem> nodes{};
    std::optional<std::string> focusId{};
    std::optional<NativeGameUiFrameInsets> insets{};
    static constexpr std::size_t kOmitted_safeArea = 0;
    static constexpr std::size_t kOmitted_focusNavigation = 1;
    static constexpr std::size_t kOmitted_nodes = 2;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameUiFrame&) const = default;
};

struct NativeGameParticleSample {
    std::string entityId{};
    std::string emitterId{};
    std::array<double, 3> position{};
    std::array<double, 3> velocity{};
    std::array<double, 3> color{};
    double opacity{};
    double life{};
    double size{};
    double rotation{};
    double age{};
    double lifetime{};
    NativeGameParticleRender render{};
    NativeGameParticleSampleBlend blend{};
    bool unlit{};
    double softness{};
    static constexpr std::size_t kOmitted_entityId = 0;
    static constexpr std::size_t kOmitted_emitterId = 1;
    static constexpr std::size_t kOmitted_position = 2;
    static constexpr std::size_t kOmitted_velocity = 3;
    static constexpr std::size_t kOmitted_color = 4;
    static constexpr std::size_t kOmitted_opacity = 5;
    static constexpr std::size_t kOmitted_life = 6;
    static constexpr std::size_t kOmitted_size = 7;
    static constexpr std::size_t kOmitted_rotation = 8;
    static constexpr std::size_t kOmitted_age = 9;
    static constexpr std::size_t kOmitted_lifetime = 10;
    static constexpr std::size_t kOmitted_render = 11;
    static constexpr std::size_t kOmitted_blend = 12;
    static constexpr std::size_t kOmitted_unlit = 13;
    static constexpr std::size_t kOmitted_softness = 14;
    std::bitset<15> omittedFields_{};

    bool operator==(const NativeGameParticleSample&) const = default;
};

struct NativeFrameEntity3DVisualModel {
    std::string kind{};
    std::string assetId{};
    std::optional<bool> cameraRelative{};
    std::optional<bool> castShadow{};
    std::optional<bool> receiveShadow{};
    std::optional<int64_t> animation{};
    std::optional<double> animationTime{};
    std::optional<bool> animationLoop{};
    static constexpr std::size_t kOmitted_kind = 0;
    static constexpr std::size_t kOmitted_assetId = 1;
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeFrameEntity3DVisualModel&) const = default;
};

using NativeFrameEntity3DVisual = std::variant<NativeGameVisualPrimitive, NativeFrameEntity3DVisualModel, OpaqueJson>;

struct NativeGame3dVisualOverride {
    std::array<double, 4> rotation{};
    static constexpr std::size_t kOmitted_rotation = 0;
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGame3dVisualOverride&) const = default;
};

struct NativeFrameEntity3D {
    std::string id{};
    std::string name = std::string("Entity");
    std::optional<std::string> parentId{};
    std::optional<std::string> prefabId{};
    std::vector<NativeGamePrefabOverride> prefabOverrides = {};
    std::optional<NativeGameBody> body{};
    std::optional<NativeGameCollider> collider{};
    std::optional<NativeGameCharacter> character{};
    std::optional<NativeGameGameplay> gameplay{};
    std::optional<NativeFrameEntity3DVisual> visual{};
    std::optional<NativeGameCamera3D> camera3d{};
    std::optional<NativeGameAnimator3D> animator3d{};
    std::optional<NativeGameLight3D> light3d{};
    std::optional<NativeGameDecal3D> decal3d{};
    std::optional<NativeGameParticles> particles{};
    NativeGameTransform transform{};
    std::optional<NativeGamePlayerSpawn> playerSpawn{};
    std::optional<NativeGameReplication> replication{};
    std::map<std::string, OpaqueJson> props = {};
    std::vector<std::string> assetIds = {};
    std::vector<NativeGameBehavior> behaviors = {};
    std::optional<bool> grounded{};
    std::optional<int64_t> runtimeAge{};
    std::optional<int64_t> spawnTick{};
    std::optional<std::array<double, 3>> velocity{};
    std::optional<NativeGame3dVisualOverride> visualOverride{};
    static constexpr std::size_t kOmitted_id = 0;
    static constexpr std::size_t kOmitted_name = 1;
    static constexpr std::size_t kOmitted_prefabOverrides = 2;
    static constexpr std::size_t kOmitted_transform = 3;
    static constexpr std::size_t kOmitted_props = 4;
    static constexpr std::size_t kOmitted_assetIds = 5;
    static constexpr std::size_t kOmitted_behaviors = 6;
    std::bitset<7> omittedFields_{};

    bool operator==(const NativeFrameEntity3D&) const = default;
};

struct NativeFrame3DCameraOption1 {

    bool operator==(const NativeFrame3DCameraOption1&) const = default;
};

using NativeFrame3DCamera = std::variant<NativeGameFixedCamera, NativeFrame3DCameraOption1, OpaqueJson>;

struct NativeFrame3DLighting {

    bool operator==(const NativeFrame3DLighting&) const = default;
};

struct NativeFrame3D {
    int64_t tick{};
    int64_t generation{};
    std::string sceneId{};
    std::vector<NativeGameEvent> events{};
    std::vector<NativePresentationEvent> presentationEvents{};
    std::vector<NativeSaveRequest> hostRequests{};
    std::vector<NativeFrame2DQueryResultsItem> queryResults{};
    std::vector<NativePresentationEvent> music{};
    double score{};
    double health{};
    std::vector<NativeFrame2DLogsItem> logs{};
    std::vector<NativeGameHudWidget> hud{};
    std::string dimension{};
    std::optional<NativeGameEnvironment3D> environment{};
    std::optional<NativeGamePresentation> presentation{};
    std::optional<NativeGameUiFrame> ui{};
    std::vector<NativeGameParticleSample> particles = {};
    std::map<std::string, int64_t> authoredOrder = {};
    std::map<std::string, NativeGameTransform> worldTransforms = {};
    std::vector<NativeFrameEntity3D> entities{};
    NativeFrame3DCamera camera{};
    NativeFrame3DLighting lighting{};
    std::vector<NativeGame2dSceneBackgroundsItem> backgrounds{};
    static constexpr std::size_t kOmitted_tick = 0;
    static constexpr std::size_t kOmitted_generation = 1;
    static constexpr std::size_t kOmitted_sceneId = 2;
    static constexpr std::size_t kOmitted_events = 3;
    static constexpr std::size_t kOmitted_presentationEvents = 4;
    static constexpr std::size_t kOmitted_hostRequests = 5;
    static constexpr std::size_t kOmitted_queryResults = 6;
    static constexpr std::size_t kOmitted_music = 7;
    static constexpr std::size_t kOmitted_score = 8;
    static constexpr std::size_t kOmitted_health = 9;
    static constexpr std::size_t kOmitted_logs = 10;
    static constexpr std::size_t kOmitted_hud = 11;
    static constexpr std::size_t kOmitted_dimension = 12;
    static constexpr std::size_t kOmitted_particles = 13;
    static constexpr std::size_t kOmitted_authoredOrder = 14;
    static constexpr std::size_t kOmitted_worldTransforms = 15;
    static constexpr std::size_t kOmitted_entities = 16;
    static constexpr std::size_t kOmitted_camera = 17;
    static constexpr std::size_t kOmitted_lighting = 18;
    static constexpr std::size_t kOmitted_backgrounds = 19;
    std::bitset<20> omittedFields_{};

    bool operator==(const NativeFrame3D&) const = default;
};

using NativeFrame = std::variant<NativeFrame2D, NativeFrame3D, OpaqueJson>;

}  // namespace nodetool::game::schema
