// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/src/native-game.ts
// Regenerate with: npx tsx packages/protocol/scripts/generate-native-game-cpp.ts

// Skipped refinements (validation-only; Schema.cpp enforces strict ingress validation): 3
//   1. NativeGameDocument|0.camera|0 (NativeGameFixedCamera, def=object): refine#1
//   2. NativeGameDocument|0.camera|1 (NativeGameFirstPersonCamera, def=object): refine#1
//   3. NativeGameScriptCommand|14.data (NativeSaveData, def=record): superRefine#1

#pragma once

#include <array>
#include <bitset>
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
struct NativeGameTransform;
struct NativeGameBehavior;
struct NativeGamePrefabOverride;
struct NativeGameBody;
struct NativeGameColliderOption0;
struct NativeGameColliderOption1;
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
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DFog&) const = default;
};

using NativeGameEnvironment3DShadowsMapSize = std::variant<int64_t, OpaqueJson>;

struct NativeGameEnvironment3DShadowsCascades {
    int64_t count = 3;
    double split = 0.5;
    double maxDistance = 200.0;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DShadowsCascades&) const = default;
};

struct NativeGameEnvironment3DShadows {
    bool enabled{};
    NativeGameEnvironment3DShadowsMapSize mapSize{};
    double extent{};
    std::optional<NativeGameEnvironment3DShadowsCascades> cascades{};
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DShadows&) const = default;
};

struct NativeGameEnvironment3DSkyColor {
    std::string kind{};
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
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DSkyProcedural&) const = default;
};

using NativeGameEnvironment3DSky = std::variant<NativeGameEnvironment3DSkyColor, NativeGameEnvironment3DSkyProcedural, OpaqueJson>;

struct NativeGameEnvironment3DPostProcessingBloom {
    double threshold = 0.85;
    double softness = 0.1;
    double radius = 0.4;
    double intensity = 1.0;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameEnvironment3DPostProcessingBloom&) const = default;
};

struct NativeGameEnvironment3DPostProcessingVignette {
    double intensity = 0.4;
    double radius = 0.5;
    double softness = 0.5;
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
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameEnvironment3D&) const = default;
};

struct NativeGameTransform {
    std::array<double, 3> position = std::array<double, 3>{0.0, 0.0, 0.0};
    std::array<double, 4> rotation = std::array<double, 4>{0.0, 0.0, 0.0, 1.0};
    std::array<double, 3> scale = std::array<double, 3>{1.0, 1.0, 1.0};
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
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGamePrefabOverride&) const = default;
};

struct NativeGameBody {
    NativeGameBodyType type{};
    double mass = 1.0;
    std::array<double, 3> velocity = std::array<double, 3>{0.0, 0.0, 0.0};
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
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGameColliderOption1&) const = default;
};

using NativeGameCollider = std::variant<NativeGameColliderOption0, NativeGameColliderOption1, OpaqueJson>;

struct NativeGameCharacter {
    double speed = 5.0;
    double jumpSpeed = 6.0;
    double maxSlopeDegrees = 45.0;
    double stepHeight = 0.3;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameCharacter&) const = default;
};

struct NativeGameGameplay {
    double health = 100.0;
    double scoreValue = 0.0;
    bool collectible = false;
    std::optional<int64_t> lifetimeTicks{};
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
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameVisualPrimitive&) const = default;
};

struct NativeGameVisualModel {
    std::string kind{};
    std::string assetId{};
    std::optional<bool> cameraRelative{};
    std::optional<bool> castShadow{};
    std::optional<bool> receiveShadow{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameVisualModel&) const = default;
};

using NativeGameVisual = std::variant<NativeGameVisualPrimitive, NativeGameVisualModel, OpaqueJson>;

struct NativeGameCamera3DProjection {
    std::string kind{};
    double fov = 60.0;
    double near = 0.1;
    double far = 1000.0;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameCamera3DProjection&) const = default;
};

struct NativeGameCamera3DBehavior {
    std::string kind{};
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameCamera3DBehavior&) const = default;
};

struct NativeGameCamera3D {
    NativeGameCamera3DProjection projection{};
    NativeGameCamera3DBehavior behavior{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameCamera3D&) const = default;
};

struct NativeGameAnimator3D {
    std::map<std::string, std::string> clips{};
    std::string initialClip{};
    double playbackRate = 1.0;
    bool loop = true;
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
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGameLight3DPoint&) const = default;
};

using NativeGameLight3D = std::variant<NativeGameLight3DDirectional, NativeGameLight3DPoint, OpaqueJson>;

struct NativeGameDecal3DSize {
    double x{};
    double y{};
    double z{};
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameDecal3DSize&) const = default;
};

struct NativeGameDecal3D {
    std::string assetId{};
    std::string receiverId{};
    NativeGameDecal3DSize size{};
    double opacity = 1.0;
    int64_t renderOrder = 0;
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGameDecal3D&) const = default;
};

struct NativeGameParticleEmitterBurstsItem {
    double time = 0.0;
    int64_t count{};
    int64_t cycles = 1;
    double interval = 0.1;
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterBurstsItem&) const = default;
};

struct NativeGameParticleEmitterShapePoint {
    std::string kind{};
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterShapePoint&) const = default;
};

struct NativeGameParticleEmitterShapeSphere {
    std::string kind{};
    double radius{};
    bool fromSurface = false;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterShapeSphere&) const = default;
};

struct NativeGameParticleEmitterShapeCone {
    std::string kind{};
    double angle{};
    double radius = 0.0;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterShapeCone&) const = default;
};

struct NativeGameParticleEmitterShapeBoxSize {
    double x{};
    double y{};
    double z = 0.0;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterShapeBoxSize&) const = default;
};

struct NativeGameParticleEmitterShapeBox {
    std::string kind{};
    NativeGameParticleEmitterShapeBoxSize size{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterShapeBox&) const = default;
};

using NativeGameParticleEmitterShape = std::variant<NativeGameParticleEmitterShapePoint, NativeGameParticleEmitterShapeSphere, NativeGameParticleEmitterShapeCone, NativeGameParticleEmitterShapeBox, OpaqueJson>;

struct NativeGameParticleEmitterLifetimeOption1 {
    double min{};
    double max{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterLifetimeOption1&) const = default;
};

using NativeGameParticleEmitterLifetime = std::variant<double, NativeGameParticleEmitterLifetimeOption1, OpaqueJson>;

struct NativeGameParticleEmitterSpeedOption1 {
    double min{};
    double max{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterSpeedOption1&) const = default;
};

using NativeGameParticleEmitterSpeed = std::variant<double, NativeGameParticleEmitterSpeedOption1, OpaqueJson>;

struct NativeGameParticleEmitterSizeOption1 {
    double min{};
    double max{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterSizeOption1&) const = default;
};

using NativeGameParticleEmitterSize = std::variant<double, NativeGameParticleEmitterSizeOption1, OpaqueJson>;

struct NativeGameParticleEmitterRotationOption1 {
    double min{};
    double max{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterRotationOption1&) const = default;
};

using NativeGameParticleEmitterRotation = std::variant<double, NativeGameParticleEmitterRotationOption1, OpaqueJson>;

struct NativeGameParticleEmitterSizeOverLifetimeItem {
    double t{};
    double value{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterSizeOverLifetimeItem&) const = default;
};

struct NativeGameParticleEmitterOpacityOverLifetimeItem {
    double t{};
    double value{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterOpacityOverLifetimeItem&) const = default;
};

struct NativeGameParticleEmitterColorOverLifetimeItem {
    double t{};
    std::string color{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterColorOverLifetimeItem&) const = default;
};

struct NativeGameParticleEmitterGravity {
    double x{};
    double y{};
    double z = 0.0;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameParticleEmitterGravity&) const = default;
};

struct NativeGameParticleRenderBillboard {
    std::string kind{};
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameParticleRenderBillboard&) const = default;
};

struct NativeGameParticleRenderStretched {
    std::string kind{};
    double length = 1.0;
    double speedScale = 0.1;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameParticleRenderStretched&) const = default;
};

struct NativeGameParticleRenderMesh {
    std::string kind{};
    std::string shape{};
    std::string align = std::string("world");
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
    std::bitset<18> omittedFields_{};

    bool operator==(const NativeGameParticleEmitter&) const = default;
};

struct NativeGameParticles {
    std::vector<NativeGameParticleEmitter> emitters{};
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameParticles&) const = default;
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
    std::map<std::string, OpaqueJson> props = {};
    std::vector<std::string> assetIds = {};
    std::vector<NativeGameBehavior> behaviors = {};
    std::bitset<7> omittedFields_{};

    bool operator==(const NativeGameEntity&) const = default;
};

struct NativeGameScene {
    std::string id{};
    std::string name = std::string("Scene");
    std::optional<NativeGameEnvironment3D> environment{};
    std::optional<std::string> activeCameraId{};
    std::vector<NativeGameEntity> entities = {};
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameScene&) const = default;
};

struct NativeGamePrefab {
    std::string id{};
    std::string name = std::string("Prefab");
    std::vector<NativeGameEntity> entities{};
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGamePrefab&) const = default;
};

struct NativeGameScript {
    std::string id{};
    std::string source{};
    int64_t stateVersion = 1;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameScript&) const = default;
};

struct NativeGameAssetImportSettings {
    int64_t maxVertices = 100000;
    int64_t maxIndices = 300000;
    int64_t maxNodes = 1000;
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
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGameAsset&) const = default;
};

struct NativeGameInputAction {
    std::string id{};
    std::vector<std::string> bindings = {};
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
    std::bitset<11> omittedFields_{};

    bool operator==(const NativeGameFirstPersonCamera&) const = default;
};

using NativeGameCamera = std::variant<NativeGameFixedCamera, NativeGameFirstPersonCamera, OpaqueJson>;

struct NativeGamePresentation {
    double aspectRatio{};
    double hudWidth{};
    double hudHeight{};
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGamePresentation&) const = default;
};

struct NativeGameUiTreeNodesItemPanelAnchor {
    double x{};
    double y{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameUiTreeNodesItemPanelAnchor&) const = default;
};

struct NativeGameUiTreeNodesItemPanelOffset {
    double x{};
    double y{};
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
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameUiTreeNodesItemBar&) const = default;
};

using NativeGameUiTreeNodesItem = std::variant<NativeGameUiTreeNodesItemPanel, NativeGameUiTreeNodesItemText, NativeGameUiTreeNodesItemBar, OpaqueJson>;

struct NativeGameUiTree {
    std::optional<bool> safeArea{};
    std::vector<NativeGameUiTreeNodesItem> nodes{};
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameUiTree&) const = default;
};

struct NativeGameHudWidgetText {
    std::string kind{};
    std::string id{};
    std::array<double, 4> bounds{};
    std::string text{};
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameHudWidgetText&) const = default;
};

struct NativeGameHudWidgetButton {
    std::string kind{};
    std::string id{};
    std::array<double, 4> bounds{};
    std::string text{};
    std::string action{};
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGameHudWidgetButton&) const = default;
};

using NativeGameHudWidget = std::variant<NativeGameHudWidgetText, NativeGameHudWidgetButton, OpaqueJson>;

struct NativeGame3dDocument {
    int64_t schemaVersion{};
    std::string engine{};
    std::string dimension{};
    std::string id{};
    std::string title{};
    int64_t revision = 0;
    std::string initialSceneId{};
    std::vector<NativeGameScene> scenes{};
    std::vector<NativeGamePrefab> prefabs = {};
    std::vector<NativeGameScript> scripts = {};
    std::vector<NativeGameAsset> assets = {};
    std::vector<NativeGameInputAction> inputActions = {};
    std::optional<NativeGameCamera> camera{};
    std::optional<NativeGamePresentation> presentation{};
    std::optional<NativeGameUiTree> ui{};
    std::vector<NativeGameHudWidget> hud = {};
    std::bitset<13> omittedFields_{};

    bool operator==(const NativeGame3dDocument&) const = default;
};

struct NativeGame2dTransform {
    double x = 0.0;
    double y = 0.0;
    double rotation = 0.0;
    double scaleX = 1.0;
    double scaleY = 1.0;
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
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGame2dPrefabOverride&) const = default;
};

struct NativeGame2dEntityBody2dVelocity {
    double x{};
    double y{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dEntityBody2dVelocity&) const = default;
};

struct NativeGame2dEntityBody2d {
    NativeGame2dEntityBody2dType type{};
    NativeGame2dEntityBody2dVelocity velocity{};
    std::optional<double> gravityScale{};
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
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGame2dEntityCollider2d&) const = default;
};

struct NativeGame2dEntitySpriteFrame {
    int64_t x{};
    int64_t y{};
    int64_t width{};
    int64_t height{};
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
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGame2dEntitySprite&) const = default;
};

struct NativeGame2dEntityAnimatorClipsValue {
    std::vector<NativeGame2dEntitySpriteFrame> frames{};
    int64_t ticksPerFrame{};
    bool loop = true;
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dEntityAnimatorClipsValue&) const = default;
};

struct NativeGame2dEntityAnimator {
    std::vector<NativeGame2dEntitySpriteFrame> frames{};
    int64_t ticksPerFrame{};
    bool loop = true;
    std::optional<std::map<std::string, NativeGame2dEntityAnimatorClipsValue>> clips{};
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
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dEntityTilemap&) const = default;
};

struct NativeGame2dEntityCamera2d {
    double zoom = 1.0;
    double width{};
    double height{};
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dEntityCamera2d&) const = default;
};

struct NativeGame2dEntityLight2d {
    std::string color{};
    double intensity{};
    double radius{};
    double falloff = 1.0;
    std::optional<NativeGame2dEntityBody2dVelocity> offset{};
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
    std::map<std::string, OpaqueJson> props = {};
    std::vector<std::string> assetIds = {};
    std::vector<NativeGameBehavior> behaviors = {};
    std::bitset<7> omittedFields_{};

    bool operator==(const NativeGame2dEntity&) const = default;
};

struct NativeGame2dVector {
    double x{};
    double y{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dVector&) const = default;
};

struct NativeGame2dSceneLightingAmbient {
    std::string color{};
    double intensity{};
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
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGame2dSceneLightingPointsItem&) const = default;
};

struct NativeGame2dSceneLighting {
    std::optional<bool> required{};
    NativeGame2dSceneLightingAmbient ambient{};
    std::vector<NativeGame2dSceneLightingPointsItem> points{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dSceneLighting&) const = default;
};

struct NativeGame2dSceneBackgroundsItemParallax {
    double x{};
    double y{};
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
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dScene&) const = default;
};

struct NativeGame2dPrefab {
    std::string id{};
    std::string name = std::string("Prefab");
    std::vector<NativeGame2dEntity> entities{};
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dPrefab&) const = default;
};

struct NativeGame2dAssetPivot {
    double x{};
    double y{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dAssetPivot&) const = default;
};

struct NativeGame2dAssetTrim {
    int64_t sourceWidth{};
    int64_t sourceHeight{};
    int64_t x{};
    int64_t y{};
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
    NativeGame2dVector gravity{};
    std::optional<std::string> healthEntityId{};
    std::optional<NativeGame2dEntityCamera2d> camera2d{};
    std::optional<NativeGame2dSceneLighting> lighting{};
    std::vector<NativeGame2dSceneBackgroundsItem> backgrounds = {};
    std::bitset<15> omittedFields_{};

    bool operator==(const NativeGame2dDocument&) const = default;
};

using NativeGameDocument = std::variant<NativeGame3dDocument, NativeGame2dDocument, OpaqueJson>;

struct NativeGameScriptCommandSpawn {
    std::string kind{};
    NativeGameEntity entity{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandSpawn&) const = default;
};

struct NativeGameScriptCommandDespawn {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameScriptCommandDespawn&) const = default;
};

struct NativeGameScriptCommandSetPosition {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 3> position{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandSetPosition&) const = default;
};

struct NativeGameScriptCommandSetVelocity {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 3> velocity{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandSetVelocity&) const = default;
};

struct NativeGameScriptCommandApplyImpulse {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 3> impulse{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandApplyImpulse&) const = default;
};

struct NativeGameScriptCommandMove {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 3> direction{};
    std::optional<bool> jump{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandMove&) const = default;
};

struct NativeGameScriptCommandEmit {
    std::string kind{};
    std::string name{};
    std::optional<OpaqueJson> data{};
    std::optional<std::string> entityId{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandEmit&) const = default;
};

struct NativeGameScriptCommandQuery {
    std::string kind{};
    std::string queryId{};
    std::array<double, 3> origin{};
    std::array<double, 3> direction{};
    double maxDistance{};
    std::bitset<5> omittedFields_{};

    bool operator==(const NativeGameScriptCommandQuery&) const = default;
};

struct NativeGameScriptCommandScore {
    std::string kind{};
    double amount{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandScore&) const = default;
};

struct NativeGameScriptCommandHealth {
    std::string kind{};
    std::optional<std::string> entityId{};
    double amount{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandHealth&) const = default;
};

struct NativeGameScriptCommandTransition {
    std::string kind{};
    std::string sceneId{};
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
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGameScriptCommandAudio&) const = default;
};

struct NativeGameScriptCommandStopAudio {
    std::string kind{};
    std::string voiceId{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandStopAudio&) const = default;
};

struct NativeGameScriptCommandParticles {
    std::string kind{};
    std::optional<std::string> entityId{};
    int64_t count{};
    std::optional<std::array<double, 3>> position{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandParticles&) const = default;
};

struct NativeSaveCommand {
    std::string kind{};
    NativeSaveScope scope = NativeSaveScope::Progress;
    std::string slot{};
    std::map<std::string, OpaqueJson> data{};
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeSaveCommand&) const = default;
};

struct NativeLoadCommand {
    std::string kind{};
    NativeSaveScope scope = NativeSaveScope::Progress;
    std::string slot{};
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
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandUi&) const = default;
};

struct NativeGameScriptCommandEmitParticles {
    std::string kind{};
    std::optional<std::string> emitter{};
    std::optional<int64_t> count{};
    std::optional<std::string> entityId{};
    std::bitset<1> omittedFields_{};

    bool operator==(const NativeGameScriptCommandEmitParticles&) const = default;
};

struct NativeGameScriptCommandSetVisual {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 4> rotation{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameScriptCommandSetVisual&) const = default;
};

using NativeGameScriptCommand = std::variant<NativeGameScriptCommandSpawn, NativeGameScriptCommandDespawn, NativeGameScriptCommandSetPosition, NativeGameScriptCommandSetVelocity, NativeGameScriptCommandApplyImpulse, NativeGameScriptCommandMove, NativeGameScriptCommandEmit, NativeGameScriptCommandQuery, NativeGameScriptCommandScore, NativeGameScriptCommandHealth, NativeGameScriptCommandTransition, NativeGameScriptCommandAudio, NativeGameScriptCommandStopAudio, NativeGameScriptCommandParticles, NativeSaveCommand, NativeLoadCommand, NativeGameScriptCommandUi, NativeGameScriptCommandEmitParticles, NativeGameScriptCommandSetVisual, OpaqueJson>;

struct NativeGame2dScriptCommandSpawn {
    std::string kind{};
    NativeGame2dEntity entity{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandSpawn&) const = default;
};

struct NativeGame2dScriptCommandPlayAnimation {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::string clip{};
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
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandSetVisual&) const = default;
};

struct NativeGame2dScriptCommandSetPosition {
    std::string kind{};
    std::optional<std::string> entityId{};
    NativeGame2dVector position{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandSetPosition&) const = default;
};

struct NativeGame2dScriptCommandSetVelocity {
    std::string kind{};
    std::optional<std::string> entityId{};
    NativeGame2dVector velocity{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandSetVelocity&) const = default;
};

struct NativeGame2dScriptCommandMove {
    std::string kind{};
    std::optional<std::string> entityId{};
    NativeGame2dVector direction{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandMove&) const = default;
};

struct NativeGame2dScriptCommandQuery {
    std::string kind{};
    std::string queryId{};
    NativeGame2dVector origin{};
    NativeGame2dVector direction{};
    double maxDistance{};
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
    std::bitset<6> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandAudio&) const = default;
};

struct NativeGame2dScriptCommandParticles {
    std::string kind{};
    std::optional<std::string> entityId{};
    int64_t count{};
    std::optional<NativeGame2dVector> position{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dScriptCommandParticles&) const = default;
};

using NativeGame2dScriptCommand = std::variant<NativeGameScriptCommandDespawn, NativeGameScriptCommandEmit, NativeGameScriptCommandScore, NativeGameScriptCommandHealth, NativeGameScriptCommandTransition, NativeGameScriptCommandStopAudio, NativeGame2dScriptCommandSpawn, NativeGame2dScriptCommandPlayAnimation, NativeGame2dScriptCommandSetVisual, NativeGame2dScriptCommandSetPosition, NativeGame2dScriptCommandSetVelocity, NativeGame2dScriptCommandMove, NativeGame2dScriptCommandQuery, NativeGame2dScriptCommandAudio, NativeGame2dScriptCommandParticles, NativeSaveCommand, NativeLoadCommand, OpaqueJson>;

struct NativeGameOperationAddScene {
    std::string kind{};
    NativeGameScene scene{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationAddScene&) const = default;
};

struct NativeGameOperationRemoveScene {
    std::string kind{};
    std::string sceneId{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationRemoveScene&) const = default;
};

struct NativeGameOperationAddEntity {
    std::string kind{};
    std::string sceneId{};
    NativeGameEntity entity{};
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameOperationAddEntity&) const = default;
};

struct NativeGameOperationUpdateEntity {
    std::string kind{};
    std::string sceneId{};
    NativeGameEntity entity{};
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameOperationUpdateEntity&) const = default;
};

struct NativeGameOperationRemoveEntity {
    std::string kind{};
    std::string sceneId{};
    std::string entityId{};
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameOperationRemoveEntity&) const = default;
};

struct NativeGameOperationCloneEntity {
    std::string kind{};
    std::string sceneId{};
    std::string entityId{};
    std::string newId{};
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameOperationCloneEntity&) const = default;
};

struct NativeGameOperationAddPrefab {
    std::string kind{};
    NativeGamePrefab prefab{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationAddPrefab&) const = default;
};

struct NativeGameOperationRemovePrefab {
    std::string kind{};
    std::string prefabId{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationRemovePrefab&) const = default;
};

struct NativeGameOperationSetScript {
    std::string kind{};
    NativeGameScript script{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationSetScript&) const = default;
};

struct NativeGameOperationRemoveScript {
    std::string kind{};
    std::string scriptId{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationRemoveScript&) const = default;
};

struct NativeGameOperationSetAsset {
    std::string kind{};
    NativeGameAsset asset{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationSetAsset&) const = default;
};

struct NativeGameOperationRemoveAsset {
    std::string kind{};
    std::string assetId{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationRemoveAsset&) const = default;
};

struct NativeGameOperationSetInputActions {
    std::string kind{};
    std::vector<NativeGameInputAction> inputActions{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationSetInputActions&) const = default;
};

struct NativeGameOperationSetTitle {
    std::string kind{};
    std::string title{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationSetTitle&) const = default;
};

struct NativeGameOperationReplaceDocument {
    std::string kind{};
    NativeGame3dDocument document{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameOperationReplaceDocument&) const = default;
};

using NativeGameOperation = std::variant<NativeGameOperationAddScene, NativeGameOperationRemoveScene, NativeGameOperationAddEntity, NativeGameOperationUpdateEntity, NativeGameOperationRemoveEntity, NativeGameOperationCloneEntity, NativeGameOperationAddPrefab, NativeGameOperationRemovePrefab, NativeGameOperationSetScript, NativeGameOperationRemoveScript, NativeGameOperationSetAsset, NativeGameOperationRemoveAsset, NativeGameOperationSetInputActions, NativeGameOperationSetTitle, NativeGameOperationReplaceDocument, OpaqueJson>;

struct NativeGameTransaction {
    std::string requestId{};
    int64_t expectedRevision{};
    std::vector<NativeGameOperation> operations{};
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGameTransaction&) const = default;
};

struct NativeGame2dOperationSetAsset {
    std::string kind{};
    NativeGame2dAsset asset{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dOperationSetAsset&) const = default;
};

struct NativeGame2dOperationAddScene {
    std::string kind{};
    NativeGame2dScene scene{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dOperationAddScene&) const = default;
};

struct NativeGame2dOperationAddEntity {
    std::string kind{};
    std::string sceneId{};
    NativeGame2dEntity entity{};
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dOperationAddEntity&) const = default;
};

struct NativeGame2dOperationUpdateEntity {
    std::string kind{};
    std::string sceneId{};
    NativeGame2dEntity entity{};
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeGame2dOperationUpdateEntity&) const = default;
};

struct NativeGame2dOperationAddPrefab {
    std::string kind{};
    NativeGame2dPrefab prefab{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dOperationAddPrefab&) const = default;
};

struct NativeGame2dOperationReplaceDocument {
    std::string kind{};
    NativeGame2dDocument document{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGame2dOperationReplaceDocument&) const = default;
};

using NativeGame2dOperation = std::variant<NativeGame2dOperationSetAsset, NativeGameOperationRemoveScene, NativeGameOperationRemoveEntity, NativeGameOperationCloneEntity, NativeGameOperationRemovePrefab, NativeGameOperationSetScript, NativeGameOperationRemoveScript, NativeGameOperationRemoveAsset, NativeGameOperationSetInputActions, NativeGameOperationSetTitle, NativeGame2dOperationAddScene, NativeGame2dOperationAddEntity, NativeGame2dOperationUpdateEntity, NativeGame2dOperationAddPrefab, NativeGame2dOperationReplaceDocument, OpaqueJson>;

struct NativeGame2dTransaction {
    std::string requestId{};
    int64_t expectedRevision{};
    std::vector<NativeGame2dOperation> operations{};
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
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameEventOption0&) const = default;
};

struct NativeGameEventOption1 {
    std::string kind{};
    std::string name{};
    std::optional<OpaqueJson> data{};
    std::optional<std::string> entityId{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameEventOption1&) const = default;
};

struct NativeGameEventOption2 {
    std::string kind{};
    std::string entityId{};
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeGameEventOption2&) const = default;
};

struct NativeGameEventOption3 {
    std::string kind{};
    std::string sceneId{};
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
    std::bitset<3> omittedFields_{};

    bool operator==(const NativeFrame2DQueryResultsItem&) const = default;
};

struct NativeFrame2DLogsItem {
    std::string entityId{};
    std::string behaviorId{};
    int64_t tick{};
    std::string message{};
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeFrame2DLogsItem&) const = default;
};

struct NativeFrameEntity2DTouching {
    bool up{};
    bool down{};
    bool left{};
    bool right{};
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
    std::bitset<7> omittedFields_{};

    bool operator==(const NativeFrameEntity2D&) const = default;
};

struct NativeFrame2DCamera {
    double zoom = 1.0;
    double width{};
    double height{};
    double x{};
    double y{};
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
    std::bitset<19> omittedFields_{};

    bool operator==(const NativeFrame2D&) const = default;
};

struct NativeGameUiFrameInsets {
    double top{};
    double right{};
    double bottom{};
    double left{};
    std::bitset<4> omittedFields_{};

    bool operator==(const NativeGameUiFrameInsets&) const = default;
};

struct NativeGameUiFrame {
    bool safeArea{};
    bool focusNavigation{};
    std::vector<NativeGameUiTreeNodesItem> nodes{};
    std::optional<std::string> focusId{};
    std::optional<NativeGameUiFrameInsets> insets{};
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
    std::bitset<2> omittedFields_{};

    bool operator==(const NativeFrameEntity3DVisualModel&) const = default;
};

using NativeFrameEntity3DVisual = std::variant<NativeGameVisualPrimitive, NativeFrameEntity3DVisualModel, OpaqueJson>;

struct NativeGame3dVisualOverride {
    std::array<double, 4> rotation{};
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
    std::map<std::string, OpaqueJson> props = {};
    std::vector<std::string> assetIds = {};
    std::vector<NativeGameBehavior> behaviors = {};
    std::optional<bool> grounded{};
    std::optional<int64_t> runtimeAge{};
    std::optional<int64_t> spawnTick{};
    std::optional<std::array<double, 3>> velocity{};
    std::optional<NativeGame3dVisualOverride> visualOverride{};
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
    std::bitset<20> omittedFields_{};

    bool operator==(const NativeFrame3D&) const = default;
};

using NativeFrame = std::variant<NativeFrame2D, NativeFrame3D, OpaqueJson>;

}  // namespace nodetool::game::schema
