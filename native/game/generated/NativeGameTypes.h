// GENERATED FILE — DO NOT EDIT.
// Source of truth: packages/protocol/src/native-game.ts
// Regenerate with: npx tsx packages/protocol/scripts/generate-native-game-cpp.ts

// Skipped refinements (validation-only; Schema.cpp enforces strict ingress validation): 3
//   1. NativeGameDocument|0.camera|0 (NativeGameFixedCamera, def=object): refine#1
//   2. NativeGameDocument|0.camera|1 (NativeGameFirstPersonCamera, def=object): refine#1
//   3. NativeGameScriptCommand|14.data (NativeSaveData, def=record): superRefine#1

#pragma once

#include <nlohmann/json.hpp>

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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameEnvironment3DAmbient fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameEnvironment3DFog {
    std::string kind{};
    std::string color{};
    double density = 0.02;
    double baseHeight = 0.0;
    double heightFalloff = 0.2;
    double maxOpacity = 1.0;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<6> omittedFields_{};

    static NativeGameEnvironment3DFog fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameEnvironment3DShadowsMapSize = std::variant<int64_t, nlohmann::json>;
NativeGameEnvironment3DShadowsMapSize fromJson_NativeGameEnvironment3DShadowsMapSize(const nlohmann::json& val);
nlohmann::json toJson_NativeGameEnvironment3DShadowsMapSize(const NativeGameEnvironment3DShadowsMapSize& val);

struct NativeGameEnvironment3DShadowsCascades {
    int64_t count = 3;
    double split = 0.5;
    double maxDistance = 200.0;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameEnvironment3DShadowsCascades fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameEnvironment3DShadows {
    bool enabled{};
    NativeGameEnvironment3DShadowsMapSize mapSize{};
    double extent{};
    std::optional<NativeGameEnvironment3DShadowsCascades> cascades{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameEnvironment3DShadows fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameEnvironment3DSkyColor {
    std::string kind{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<1> omittedFields_{};

    static NativeGameEnvironment3DSkyColor fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameEnvironment3DSkyProcedural {
    std::string kind{};
    std::optional<std::string> sunEntityId{};
    double turbidity = 10.0;
    double rayleigh = 2.0;
    std::string groundColor = std::string("#3d3a36");
    double intensity = 1.0;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<5> omittedFields_{};

    static NativeGameEnvironment3DSkyProcedural fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameEnvironment3DSky = std::variant<NativeGameEnvironment3DSkyColor, NativeGameEnvironment3DSkyProcedural, nlohmann::json>;
NativeGameEnvironment3DSky fromJson_NativeGameEnvironment3DSky(const nlohmann::json& val);
nlohmann::json toJson_NativeGameEnvironment3DSky(const NativeGameEnvironment3DSky& val);

struct NativeGameEnvironment3DPostProcessingBloom {
    double threshold = 0.85;
    double softness = 0.1;
    double radius = 0.4;
    double intensity = 1.0;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGameEnvironment3DPostProcessingBloom fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameEnvironment3DPostProcessingVignette {
    double intensity = 0.4;
    double radius = 0.5;
    double softness = 0.5;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameEnvironment3DPostProcessingVignette fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameEnvironment3DPostProcessing {
    bool enabled = true;
    double exposure = 1.0;
    std::string toneMapping{};
    std::optional<NativeGameEnvironment3DPostProcessingBloom> bloom{};
    std::optional<NativeGameEnvironment3DPostProcessingVignette> vignette{};
    std::string antialias{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGameEnvironment3DPostProcessing fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameEnvironment3D {
    std::string background = std::string("#202838");
    NativeGameEnvironment3DAmbient ambient{};
    std::optional<NativeGameEnvironment3DFog> fog{};
    NativeGameEnvironment3DShadows shadows{};
    std::optional<NativeGameEnvironment3DSky> sky{};
    NativeGameEnvironment3DPostProcessing postProcessing{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGameEnvironment3D fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameTransform {
    std::array<double, 3> position = std::array<double, 3>{0.0, 0.0, 0.0};
    std::array<double, 4> rotation = std::array<double, 4>{0.0, 0.0, 0.0, 1.0};
    std::array<double, 3> scale = std::array<double, 3>{1.0, 1.0, 1.0};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameTransform fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameBehavior {
    std::string id{};
    std::string scriptId{};
    std::map<std::string, nlohmann::json> props = {};
    int64_t maxCommands = 128;
    double maxTickMs = 20.0;
    int64_t maxStateBytes = 65536;
    int64_t maxTimers = 32;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<7> omittedFields_{};

    static NativeGameBehavior fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGamePrefabOverride {
    std::string entityId{};
    std::optional<std::string> name{};
    std::optional<NativeGameTransform> transform{};
    std::optional<std::map<std::string, nlohmann::json>> props{};
    std::optional<std::vector<NativeGameBehavior>> behaviors{};
    std::optional<std::vector<std::string>> assetIds{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<1> omittedFields_{};

    static NativeGamePrefabOverride fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameBody {
    NativeGameBodyType type{};
    double mass = 1.0;
    std::array<double, 3> velocity = std::array<double, 3>{0.0, 0.0, 0.0};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameBody fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameColliderOption0 {
    NativeGameColliderOption0Shape shape{};
    std::array<double, 3> halfExtents = std::array<double, 3>{0.5, 0.5, 0.5};
    double radius = 0.5;
    double halfHeight = 0.5;
    bool sensor = false;
    int64_t layer = 0;
    int64_t mask = 65535;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<7> omittedFields_{};

    static NativeGameColliderOption0 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameColliderOption1 {
    std::string shape{};
    std::vector<std::array<double, 3>> vertices{};
    std::vector<int64_t> indices{};
    bool sensor = false;
    int64_t layer = 0;
    int64_t mask = 65535;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<6> omittedFields_{};

    static NativeGameColliderOption1 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameCollider = std::variant<NativeGameColliderOption0, NativeGameColliderOption1, nlohmann::json>;
NativeGameCollider fromJson_NativeGameCollider(const nlohmann::json& val);
nlohmann::json toJson_NativeGameCollider(const NativeGameCollider& val);

struct NativeGameCharacter {
    double speed = 5.0;
    double jumpSpeed = 6.0;
    double maxSlopeDegrees = 45.0;
    double stepHeight = 0.3;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGameCharacter fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameGameplay {
    double health = 100.0;
    double scoreValue = 0.0;
    bool collectible = false;
    std::optional<int64_t> lifetimeTicks{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameGameplay fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameMaterial3D {
    std::string color = std::string("#ffffff");
    double metalness = 0.0;
    double roughness = 0.8;
    double opacity = 1.0;
    std::optional<std::string> emissive{};
    NativeGameMaterial3DAlphaMode alphaMode = NativeGameMaterial3DAlphaMode::Opaque;
    double alphaCutoff = 0.5;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<6> omittedFields_{};

    static NativeGameMaterial3D fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameVisualPrimitive {
    std::string kind{};
    NativeGameVisualPrimitiveShape shape{};
    std::array<double, 4> color = std::array<double, 4>{0.7, 0.7, 0.7, 1.0};
    std::array<double, 3> size = std::array<double, 3>{1.0, 1.0, 1.0};
    std::optional<NativeGameMaterial3D> material{};
    std::optional<bool> castShadow{};
    std::optional<bool> receiveShadow{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGameVisualPrimitive fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameVisualModel {
    std::string kind{};
    std::string assetId{};
    std::optional<bool> cameraRelative{};
    std::optional<bool> castShadow{};
    std::optional<bool> receiveShadow{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameVisualModel fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameVisual = std::variant<NativeGameVisualPrimitive, NativeGameVisualModel, nlohmann::json>;
NativeGameVisual fromJson_NativeGameVisual(const nlohmann::json& val);
nlohmann::json toJson_NativeGameVisual(const NativeGameVisual& val);

struct NativeGameCamera3DProjection {
    std::string kind{};
    double fov = 60.0;
    double near = 0.1;
    double far = 1000.0;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGameCamera3DProjection fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameCamera3DBehavior {
    std::string kind{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<1> omittedFields_{};

    static NativeGameCamera3DBehavior fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameCamera3D {
    NativeGameCamera3DProjection projection{};
    NativeGameCamera3DBehavior behavior{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameCamera3D fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameAnimator3D {
    std::map<std::string, std::string> clips{};
    std::string initialClip{};
    double playbackRate = 1.0;
    bool loop = true;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGameAnimator3D fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameLight3DDirectional {
    std::string kind{};
    std::string color{};
    double intensity{};
    bool castShadow = false;
    std::optional<double> shadowBias{};
    std::optional<double> shadowNormalBias{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGameLight3DDirectional fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<5> omittedFields_{};

    static NativeGameLight3DPoint fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameLight3D = std::variant<NativeGameLight3DDirectional, NativeGameLight3DPoint, nlohmann::json>;
NativeGameLight3D fromJson_NativeGameLight3D(const nlohmann::json& val);
nlohmann::json toJson_NativeGameLight3D(const NativeGameLight3D& val);

struct NativeGameDecal3DSize {
    double x{};
    double y{};
    double z{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameDecal3DSize fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameDecal3D {
    std::string assetId{};
    std::string receiverId{};
    NativeGameDecal3DSize size{};
    double opacity = 1.0;
    int64_t renderOrder = 0;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<5> omittedFields_{};

    static NativeGameDecal3D fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameParticleEmitterBurstsItem {
    double time = 0.0;
    int64_t count{};
    int64_t cycles = 1;
    double interval = 0.1;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGameParticleEmitterBurstsItem fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameParticleEmitterShapePoint {
    std::string kind{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<1> omittedFields_{};

    static NativeGameParticleEmitterShapePoint fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameParticleEmitterShapeSphere {
    std::string kind{};
    double radius{};
    bool fromSurface = false;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameParticleEmitterShapeSphere fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameParticleEmitterShapeCone {
    std::string kind{};
    double angle{};
    double radius = 0.0;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameParticleEmitterShapeCone fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameParticleEmitterShapeBoxSize {
    double x{};
    double y{};
    double z = 0.0;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameParticleEmitterShapeBoxSize fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameParticleEmitterShapeBox {
    std::string kind{};
    NativeGameParticleEmitterShapeBoxSize size{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameParticleEmitterShapeBox fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameParticleEmitterShape = std::variant<NativeGameParticleEmitterShapePoint, NativeGameParticleEmitterShapeSphere, NativeGameParticleEmitterShapeCone, NativeGameParticleEmitterShapeBox, nlohmann::json>;
NativeGameParticleEmitterShape fromJson_NativeGameParticleEmitterShape(const nlohmann::json& val);
nlohmann::json toJson_NativeGameParticleEmitterShape(const NativeGameParticleEmitterShape& val);

struct NativeGameParticleEmitterLifetimeOption1 {
    double min{};
    double max{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameParticleEmitterLifetimeOption1 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameParticleEmitterLifetime = std::variant<double, NativeGameParticleEmitterLifetimeOption1, nlohmann::json>;
NativeGameParticleEmitterLifetime fromJson_NativeGameParticleEmitterLifetime(const nlohmann::json& val);
nlohmann::json toJson_NativeGameParticleEmitterLifetime(const NativeGameParticleEmitterLifetime& val);

struct NativeGameParticleEmitterSpeedOption1 {
    double min{};
    double max{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameParticleEmitterSpeedOption1 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameParticleEmitterSpeed = std::variant<double, NativeGameParticleEmitterSpeedOption1, nlohmann::json>;
NativeGameParticleEmitterSpeed fromJson_NativeGameParticleEmitterSpeed(const nlohmann::json& val);
nlohmann::json toJson_NativeGameParticleEmitterSpeed(const NativeGameParticleEmitterSpeed& val);

struct NativeGameParticleEmitterSizeOption1 {
    double min{};
    double max{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameParticleEmitterSizeOption1 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameParticleEmitterSize = std::variant<double, NativeGameParticleEmitterSizeOption1, nlohmann::json>;
NativeGameParticleEmitterSize fromJson_NativeGameParticleEmitterSize(const nlohmann::json& val);
nlohmann::json toJson_NativeGameParticleEmitterSize(const NativeGameParticleEmitterSize& val);

struct NativeGameParticleEmitterRotationOption1 {
    double min{};
    double max{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameParticleEmitterRotationOption1 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameParticleEmitterRotation = std::variant<double, NativeGameParticleEmitterRotationOption1, nlohmann::json>;
NativeGameParticleEmitterRotation fromJson_NativeGameParticleEmitterRotation(const nlohmann::json& val);
nlohmann::json toJson_NativeGameParticleEmitterRotation(const NativeGameParticleEmitterRotation& val);

struct NativeGameParticleEmitterSizeOverLifetimeItem {
    double t{};
    double value{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameParticleEmitterSizeOverLifetimeItem fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameParticleEmitterOpacityOverLifetimeItem {
    double t{};
    double value{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameParticleEmitterOpacityOverLifetimeItem fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameParticleEmitterColorOverLifetimeItem {
    double t{};
    std::string color{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameParticleEmitterColorOverLifetimeItem fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameParticleEmitterGravity {
    double x{};
    double y{};
    double z = 0.0;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameParticleEmitterGravity fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameParticleRenderBillboard {
    std::string kind{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<1> omittedFields_{};

    static NativeGameParticleRenderBillboard fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameParticleRenderStretched {
    std::string kind{};
    double length = 1.0;
    double speedScale = 0.1;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameParticleRenderStretched fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameParticleRenderMesh {
    std::string kind{};
    std::string shape{};
    std::string align = std::string("world");
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameParticleRenderMesh fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameParticleRender = std::variant<NativeGameParticleRenderBillboard, NativeGameParticleRenderStretched, NativeGameParticleRenderMesh, nlohmann::json>;
NativeGameParticleRender fromJson_NativeGameParticleRender(const nlohmann::json& val);
nlohmann::json toJson_NativeGameParticleRender(const NativeGameParticleRender& val);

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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<18> omittedFields_{};

    static NativeGameParticleEmitter fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameParticles {
    std::vector<NativeGameParticleEmitter> emitters{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<1> omittedFields_{};

    static NativeGameParticles fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    std::map<std::string, nlohmann::json> props = {};
    std::vector<std::string> assetIds = {};
    std::vector<NativeGameBehavior> behaviors = {};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<7> omittedFields_{};

    static NativeGameEntity fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScene {
    std::string id{};
    std::string name = std::string("Scene");
    std::optional<NativeGameEnvironment3D> environment{};
    std::optional<std::string> activeCameraId{};
    std::vector<NativeGameEntity> entities = {};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameScene fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGamePrefab {
    std::string id{};
    std::string name = std::string("Prefab");
    std::vector<NativeGameEntity> entities{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGamePrefab fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScript {
    std::string id{};
    std::string source{};
    int64_t stateVersion = 1;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameScript fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameAssetImportSettings {
    int64_t maxVertices = 100000;
    int64_t maxIndices = 300000;
    int64_t maxNodes = 1000;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameAssetImportSettings fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameAsset {
    std::string id{};
    NativeGameAssetKind kind{};
    std::string digest{};
    std::string path{};
    int64_t size{};
    std::vector<std::string> dependencies = {};
    std::optional<NativeGameAssetImportSettings> importSettings{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<6> omittedFields_{};

    static NativeGameAsset fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameInputAction {
    std::string id{};
    std::vector<std::string> bindings = {};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameInputAction fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameFixedCamera {
    std::array<double, 3> position = std::array<double, 3>{6.0, 5.0, 8.0};
    std::array<double, 3> target = std::array<double, 3>{0.0, 0.0, 0.0};
    double fov = 60.0;
    std::optional<std::array<double, 3>> up{};
    std::optional<double> near{};
    std::optional<double> far{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameFixedCamera fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<11> omittedFields_{};

    static NativeGameFirstPersonCamera fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameCamera = std::variant<NativeGameFixedCamera, NativeGameFirstPersonCamera, nlohmann::json>;
NativeGameCamera fromJson_NativeGameCamera(const nlohmann::json& val);
nlohmann::json toJson_NativeGameCamera(const NativeGameCamera& val);

struct NativeGamePresentation {
    double aspectRatio{};
    double hudWidth{};
    double hudHeight{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGamePresentation fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameUiTreeNodesItemPanelAnchor {
    double x{};
    double y{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameUiTreeNodesItemPanelAnchor fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameUiTreeNodesItemPanelOffset {
    double x{};
    double y{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameUiTreeNodesItemPanelOffset fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameUiTreeNodesItemPanel fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameUiTreeNodesItemText fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameUiTreeNodesItemBar fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameUiTreeNodesItem = std::variant<NativeGameUiTreeNodesItemPanel, NativeGameUiTreeNodesItemText, NativeGameUiTreeNodesItemBar, nlohmann::json>;
NativeGameUiTreeNodesItem fromJson_NativeGameUiTreeNodesItem(const nlohmann::json& val);
nlohmann::json toJson_NativeGameUiTreeNodesItem(const NativeGameUiTreeNodesItem& val);

struct NativeGameUiTree {
    std::optional<bool> safeArea{};
    std::vector<NativeGameUiTreeNodesItem> nodes{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<1> omittedFields_{};

    static NativeGameUiTree fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameHudWidgetText {
    std::string kind{};
    std::string id{};
    std::array<double, 4> bounds{};
    std::string text{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGameHudWidgetText fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameHudWidgetButton {
    std::string kind{};
    std::string id{};
    std::array<double, 4> bounds{};
    std::string text{};
    std::string action{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<5> omittedFields_{};

    static NativeGameHudWidgetButton fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameHudWidget = std::variant<NativeGameHudWidgetText, NativeGameHudWidgetButton, nlohmann::json>;
NativeGameHudWidget fromJson_NativeGameHudWidget(const nlohmann::json& val);
nlohmann::json toJson_NativeGameHudWidget(const NativeGameHudWidget& val);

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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<13> omittedFields_{};

    static NativeGame3dDocument fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dTransform {
    double x = 0.0;
    double y = 0.0;
    double rotation = 0.0;
    double scaleX = 1.0;
    double scaleY = 1.0;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<5> omittedFields_{};

    static NativeGame2dTransform fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dPrefabOverride {
    std::string entityId{};
    std::optional<std::string> name{};
    std::optional<NativeGame2dTransform> transform{};
    std::optional<std::map<std::string, nlohmann::json>> props{};
    std::optional<std::vector<NativeGameBehavior>> behaviors{};
    std::optional<std::vector<std::string>> assetIds{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<1> omittedFields_{};

    static NativeGame2dPrefabOverride fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dEntityBody2dVelocity {
    double x{};
    double y{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dEntityBody2dVelocity fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dEntityBody2d {
    NativeGame2dEntityBody2dType type{};
    NativeGame2dEntityBody2dVelocity velocity{};
    std::optional<double> gravityScale{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dEntityBody2d fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dEntityCollider2d {
    double width{};
    double height{};
    bool sensor = false;
    int64_t category = 1;
    int64_t mask = 4294967295;
    std::optional<bool> oneWay{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<5> omittedFields_{};

    static NativeGame2dEntityCollider2d fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dEntitySpriteFrame {
    int64_t x{};
    int64_t y{};
    int64_t width{};
    int64_t height{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGame2dEntitySpriteFrame fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGame2dEntitySprite fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dEntityAnimatorClipsValue {
    std::vector<NativeGame2dEntitySpriteFrame> frames{};
    int64_t ticksPerFrame{};
    bool loop = true;
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGame2dEntityAnimatorClipsValue fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dEntityAnimator {
    std::vector<NativeGame2dEntitySpriteFrame> frames{};
    int64_t ticksPerFrame{};
    bool loop = true;
    std::optional<std::map<std::string, NativeGame2dEntityAnimatorClipsValue>> clips{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGame2dEntityAnimator fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dEntityTilemapTilesItem {
    double x{};
    double y{};
    double width{};
    double height{};
    std::optional<NativeGame2dEntitySpriteFrame> frame{};
    std::optional<bool> solid{};
    std::optional<bool> oneWay{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGame2dEntityTilemapTilesItem fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dEntityTilemap {
    std::string assetId{};
    std::vector<NativeGame2dEntityTilemapTilesItem> tiles{};
    int64_t layer = 0;
    std::optional<bool> solid{};
    std::optional<int64_t> category{};
    std::optional<int64_t> mask{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGame2dEntityTilemap fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dEntityCamera2d {
    double zoom = 1.0;
    double width{};
    double height{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGame2dEntityCamera2d fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dEntityLight2d {
    std::string color{};
    double intensity{};
    double radius{};
    double falloff = 1.0;
    std::optional<NativeGame2dEntityBody2dVelocity> offset{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGame2dEntityLight2d fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    std::map<std::string, nlohmann::json> props = {};
    std::vector<std::string> assetIds = {};
    std::vector<NativeGameBehavior> behaviors = {};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<7> omittedFields_{};

    static NativeGame2dEntity fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dVector {
    double x{};
    double y{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dVector fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dSceneLightingAmbient {
    std::string color{};
    double intensity{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dSceneLightingAmbient fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dSceneLightingPointsItem {
    double x{};
    double y{};
    std::string color{};
    double intensity{};
    double radius{};
    double falloff{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<6> omittedFields_{};

    static NativeGame2dSceneLightingPointsItem fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dSceneLighting {
    std::optional<bool> required{};
    NativeGame2dSceneLightingAmbient ambient{};
    std::vector<NativeGame2dSceneLightingPointsItem> points{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dSceneLighting fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dSceneBackgroundsItemParallax {
    double x{};
    double y{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dSceneBackgroundsItemParallax fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<9> omittedFields_{};

    static NativeGame2dSceneBackgroundsItem fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dScene {
    std::string id{};
    std::string name = std::string("Scene");
    std::vector<NativeGame2dEntity> entities = {};
    std::optional<NativeGame2dVector> gravity{};
    std::optional<NativeGame2dSceneLighting> lighting{};
    std::optional<std::vector<NativeGame2dSceneBackgroundsItem>> backgrounds{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGame2dScene fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dPrefab {
    std::string id{};
    std::string name = std::string("Prefab");
    std::vector<NativeGame2dEntity> entities{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGame2dPrefab fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dAssetPivot {
    double x{};
    double y{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dAssetPivot fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dAssetTrim {
    int64_t sourceWidth{};
    int64_t sourceHeight{};
    int64_t x{};
    int64_t y{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGame2dAssetTrim fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<6> omittedFields_{};

    static NativeGame2dAsset fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<15> omittedFields_{};

    static NativeGame2dDocument fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameDocument = std::variant<NativeGame3dDocument, NativeGame2dDocument, nlohmann::json>;
NativeGameDocument fromJson_NativeGameDocument(const nlohmann::json& val);
nlohmann::json toJson_NativeGameDocument(const NativeGameDocument& val);

struct NativeGameScriptCommandSpawn {
    std::string kind{};
    NativeGameEntity entity{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameScriptCommandSpawn fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandDespawn {
    std::string kind{};
    std::optional<std::string> entityId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<1> omittedFields_{};

    static NativeGameScriptCommandDespawn fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandSetPosition {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 3> position{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameScriptCommandSetPosition fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandSetVelocity {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 3> velocity{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameScriptCommandSetVelocity fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandApplyImpulse {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 3> impulse{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameScriptCommandApplyImpulse fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandMove {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 3> direction{};
    std::optional<bool> jump{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameScriptCommandMove fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandEmit {
    std::string kind{};
    std::string name{};
    std::optional<nlohmann::json> data{};
    std::optional<std::string> entityId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameScriptCommandEmit fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandQuery {
    std::string kind{};
    std::string queryId{};
    std::array<double, 3> origin{};
    std::array<double, 3> direction{};
    double maxDistance{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<5> omittedFields_{};

    static NativeGameScriptCommandQuery fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandScore {
    std::string kind{};
    double amount{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameScriptCommandScore fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandHealth {
    std::string kind{};
    std::optional<std::string> entityId{};
    double amount{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameScriptCommandHealth fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandTransition {
    std::string kind{};
    std::string sceneId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameScriptCommandTransition fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<6> omittedFields_{};

    static NativeGameScriptCommandAudio fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandStopAudio {
    std::string kind{};
    std::string voiceId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameScriptCommandStopAudio fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandParticles {
    std::string kind{};
    std::optional<std::string> entityId{};
    int64_t count{};
    std::optional<std::array<double, 3>> position{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameScriptCommandParticles fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeSaveCommand {
    std::string kind{};
    NativeSaveScope scope = NativeSaveScope::Progress;
    std::string slot{};
    std::map<std::string, nlohmann::json> data{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeSaveCommand fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeLoadCommand {
    std::string kind{};
    NativeSaveScope scope = NativeSaveScope::Progress;
    std::string slot{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeLoadCommand fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandUi {
    std::string kind{};
    std::string id{};
    std::optional<std::string> text{};
    std::optional<double> value{};
    std::optional<double> max{};
    std::optional<bool> visible{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameScriptCommandUi fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandEmitParticles {
    std::string kind{};
    std::optional<std::string> emitter{};
    std::optional<int64_t> count{};
    std::optional<std::string> entityId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<1> omittedFields_{};

    static NativeGameScriptCommandEmitParticles fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameScriptCommandSetVisual {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::array<double, 4> rotation{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameScriptCommandSetVisual fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameScriptCommand = std::variant<NativeGameScriptCommandSpawn, NativeGameScriptCommandDespawn, NativeGameScriptCommandSetPosition, NativeGameScriptCommandSetVelocity, NativeGameScriptCommandApplyImpulse, NativeGameScriptCommandMove, NativeGameScriptCommandEmit, NativeGameScriptCommandQuery, NativeGameScriptCommandScore, NativeGameScriptCommandHealth, NativeGameScriptCommandTransition, NativeGameScriptCommandAudio, NativeGameScriptCommandStopAudio, NativeGameScriptCommandParticles, NativeSaveCommand, NativeLoadCommand, NativeGameScriptCommandUi, NativeGameScriptCommandEmitParticles, NativeGameScriptCommandSetVisual, nlohmann::json>;
NativeGameScriptCommand fromJson_NativeGameScriptCommand(const nlohmann::json& val);
nlohmann::json toJson_NativeGameScriptCommand(const NativeGameScriptCommand& val);

struct NativeGame2dScriptCommandSpawn {
    std::string kind{};
    NativeGame2dEntity entity{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dScriptCommandSpawn fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dScriptCommandPlayAnimation {
    std::string kind{};
    std::optional<std::string> entityId{};
    std::string clip{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dScriptCommandPlayAnimation fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dVisualOverride {
    std::optional<NativeGame2dEntitySpriteFrame> frame{};
    std::optional<std::string> tint{};
    std::optional<double> opacity{};
    std::optional<bool> flipX{};
    std::optional<double> rotation{};
    std::optional<double> scaleX{};
    std::optional<double> scaleY{};
    nlohmann::json extras = nlohmann::json::object();

    static NativeGame2dVisualOverride fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dScriptCommandSetVisual {
    std::string kind{};
    std::optional<std::string> entityId{};
    NativeGame2dVisualOverride visual{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dScriptCommandSetVisual fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dScriptCommandSetPosition {
    std::string kind{};
    std::optional<std::string> entityId{};
    NativeGame2dVector position{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dScriptCommandSetPosition fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dScriptCommandSetVelocity {
    std::string kind{};
    std::optional<std::string> entityId{};
    NativeGame2dVector velocity{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dScriptCommandSetVelocity fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dScriptCommandMove {
    std::string kind{};
    std::optional<std::string> entityId{};
    NativeGame2dVector direction{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dScriptCommandMove fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dScriptCommandQuery {
    std::string kind{};
    std::string queryId{};
    NativeGame2dVector origin{};
    NativeGame2dVector direction{};
    double maxDistance{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<5> omittedFields_{};

    static NativeGame2dScriptCommandQuery fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<6> omittedFields_{};

    static NativeGame2dScriptCommandAudio fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dScriptCommandParticles {
    std::string kind{};
    std::optional<std::string> entityId{};
    int64_t count{};
    std::optional<NativeGame2dVector> position{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dScriptCommandParticles fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGame2dScriptCommand = std::variant<NativeGameScriptCommandDespawn, NativeGameScriptCommandEmit, NativeGameScriptCommandScore, NativeGameScriptCommandHealth, NativeGameScriptCommandTransition, NativeGameScriptCommandStopAudio, NativeGame2dScriptCommandSpawn, NativeGame2dScriptCommandPlayAnimation, NativeGame2dScriptCommandSetVisual, NativeGame2dScriptCommandSetPosition, NativeGame2dScriptCommandSetVelocity, NativeGame2dScriptCommandMove, NativeGame2dScriptCommandQuery, NativeGame2dScriptCommandAudio, NativeGame2dScriptCommandParticles, NativeSaveCommand, NativeLoadCommand, nlohmann::json>;
NativeGame2dScriptCommand fromJson_NativeGame2dScriptCommand(const nlohmann::json& val);
nlohmann::json toJson_NativeGame2dScriptCommand(const NativeGame2dScriptCommand& val);

struct NativeGameOperationAddScene {
    std::string kind{};
    NativeGameScene scene{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameOperationAddScene fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationRemoveScene {
    std::string kind{};
    std::string sceneId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameOperationRemoveScene fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationAddEntity {
    std::string kind{};
    std::string sceneId{};
    NativeGameEntity entity{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameOperationAddEntity fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationUpdateEntity {
    std::string kind{};
    std::string sceneId{};
    NativeGameEntity entity{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameOperationUpdateEntity fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationRemoveEntity {
    std::string kind{};
    std::string sceneId{};
    std::string entityId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameOperationRemoveEntity fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationCloneEntity {
    std::string kind{};
    std::string sceneId{};
    std::string entityId{};
    std::string newId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGameOperationCloneEntity fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationAddPrefab {
    std::string kind{};
    NativeGamePrefab prefab{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameOperationAddPrefab fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationRemovePrefab {
    std::string kind{};
    std::string prefabId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameOperationRemovePrefab fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationSetScript {
    std::string kind{};
    NativeGameScript script{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameOperationSetScript fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationRemoveScript {
    std::string kind{};
    std::string scriptId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameOperationRemoveScript fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationSetAsset {
    std::string kind{};
    NativeGameAsset asset{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameOperationSetAsset fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationRemoveAsset {
    std::string kind{};
    std::string assetId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameOperationRemoveAsset fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationSetInputActions {
    std::string kind{};
    std::vector<NativeGameInputAction> inputActions{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameOperationSetInputActions fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationSetTitle {
    std::string kind{};
    std::string title{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameOperationSetTitle fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameOperationReplaceDocument {
    std::string kind{};
    NativeGame3dDocument document{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameOperationReplaceDocument fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameOperation = std::variant<NativeGameOperationAddScene, NativeGameOperationRemoveScene, NativeGameOperationAddEntity, NativeGameOperationUpdateEntity, NativeGameOperationRemoveEntity, NativeGameOperationCloneEntity, NativeGameOperationAddPrefab, NativeGameOperationRemovePrefab, NativeGameOperationSetScript, NativeGameOperationRemoveScript, NativeGameOperationSetAsset, NativeGameOperationRemoveAsset, NativeGameOperationSetInputActions, NativeGameOperationSetTitle, NativeGameOperationReplaceDocument, nlohmann::json>;
NativeGameOperation fromJson_NativeGameOperation(const nlohmann::json& val);
nlohmann::json toJson_NativeGameOperation(const NativeGameOperation& val);

struct NativeGameTransaction {
    std::string requestId{};
    int64_t expectedRevision{};
    std::vector<NativeGameOperation> operations{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameTransaction fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dOperationSetAsset {
    std::string kind{};
    NativeGame2dAsset asset{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dOperationSetAsset fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dOperationAddScene {
    std::string kind{};
    NativeGame2dScene scene{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dOperationAddScene fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dOperationAddEntity {
    std::string kind{};
    std::string sceneId{};
    NativeGame2dEntity entity{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGame2dOperationAddEntity fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dOperationUpdateEntity {
    std::string kind{};
    std::string sceneId{};
    NativeGame2dEntity entity{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGame2dOperationUpdateEntity fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dOperationAddPrefab {
    std::string kind{};
    NativeGame2dPrefab prefab{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dOperationAddPrefab fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGame2dOperationReplaceDocument {
    std::string kind{};
    NativeGame2dDocument document{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGame2dOperationReplaceDocument fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGame2dOperation = std::variant<NativeGame2dOperationSetAsset, NativeGameOperationRemoveScene, NativeGameOperationRemoveEntity, NativeGameOperationCloneEntity, NativeGameOperationRemovePrefab, NativeGameOperationSetScript, NativeGameOperationRemoveScript, NativeGameOperationRemoveAsset, NativeGameOperationSetInputActions, NativeGameOperationSetTitle, NativeGame2dOperationAddScene, NativeGame2dOperationAddEntity, NativeGame2dOperationUpdateEntity, NativeGame2dOperationAddPrefab, NativeGame2dOperationReplaceDocument, nlohmann::json>;
NativeGame2dOperation fromJson_NativeGame2dOperation(const nlohmann::json& val);
nlohmann::json toJson_NativeGame2dOperation(const NativeGame2dOperation& val);

struct NativeGame2dTransaction {
    std::string requestId{};
    int64_t expectedRevision{};
    std::vector<NativeGame2dOperation> operations{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGame2dTransaction fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameEventOption0 {
    std::string a{};
    std::string b{};
    bool sensor{};
    NativeGameEventOption0Phase phase{};
    std::optional<double> normalX{};
    std::optional<double> normalY{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGameEventOption0 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameEventOption1 {
    std::string kind{};
    std::string name{};
    std::optional<nlohmann::json> data{};
    std::optional<std::string> entityId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameEventOption1 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameEventOption2 {
    std::string kind{};
    std::string entityId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameEventOption2 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameEventOption3 {
    std::string kind{};
    std::string sceneId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeGameEventOption3 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeGameEvent = std::variant<NativeGameEventOption0, NativeGameEventOption1, NativeGameEventOption2, NativeGameEventOption3, nlohmann::json>;
NativeGameEvent fromJson_NativeGameEvent(const nlohmann::json& val);
nlohmann::json toJson_NativeGameEvent(const NativeGameEvent& val);

struct NativePresentationEventOption0 {
    int64_t generation{};
    int64_t tick{};
    std::string id{};
    std::optional<std::string> entityId{};
    std::string presentationType{};
    std::string kind{};
    std::optional<std::string> emitter{};
    std::optional<int64_t> count{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<5> omittedFields_{};

    static NativePresentationEventOption0 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativePresentationEventOption1Position = std::variant<std::array<double, 3>, NativeGame2dVector, nlohmann::json>;
NativePresentationEventOption1Position fromJson_NativePresentationEventOption1Position(const nlohmann::json& val);
nlohmann::json toJson_NativePresentationEventOption1Position(const NativePresentationEventOption1Position& val);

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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<10> omittedFields_{};

    static NativePresentationEventOption1 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativePresentationEventOption2 {
    int64_t generation{};
    int64_t tick{};
    std::string id{};
    std::optional<std::string> entityId{};
    std::string presentationType{};
    std::string kind{};
    std::string voiceId{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<6> omittedFields_{};

    static NativePresentationEventOption2 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<6> omittedFields_{};

    static NativePresentationEventOption3 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativePresentationEvent = std::variant<NativePresentationEventOption0, NativePresentationEventOption1, NativePresentationEventOption2, NativePresentationEventOption3, nlohmann::json>;
NativePresentationEvent fromJson_NativePresentationEvent(const nlohmann::json& val);
nlohmann::json toJson_NativePresentationEvent(const NativePresentationEvent& val);

struct NativeSaveRequestSave {
    std::string kind{};
    NativeSaveScope scope = NativeSaveScope::Progress;
    std::string slot{};
    std::map<std::string, nlohmann::json> data{};
    int64_t generation{};
    int64_t tick{};
    int64_t sequence{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<7> omittedFields_{};

    static NativeSaveRequestSave fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeSaveRequestLoad {
    std::string kind{};
    NativeSaveScope scope = NativeSaveScope::Progress;
    std::string slot{};
    int64_t generation{};
    int64_t tick{};
    int64_t sequence{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<6> omittedFields_{};

    static NativeSaveRequestLoad fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeSaveRequest = std::variant<NativeSaveRequestSave, NativeSaveRequestLoad, nlohmann::json>;
NativeSaveRequest fromJson_NativeSaveRequest(const nlohmann::json& val);
nlohmann::json toJson_NativeSaveRequest(const NativeSaveRequest& val);

struct NativeFrame2DQueryResultsItem {
    std::string queryId{};
    std::string ownerId{};
    bool hit{};
    std::optional<std::string> entityId{};
    std::optional<double> fraction{};
    std::optional<NativePresentationEventOption1Position> position{};
    std::optional<std::array<double, 3>> normal{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeFrame2DQueryResultsItem fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeFrame2DLogsItem {
    std::string entityId{};
    std::string behaviorId{};
    int64_t tick{};
    std::string message{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeFrame2DLogsItem fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeFrameEntity2DTouching {
    bool up{};
    bool down{};
    bool left{};
    bool right{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeFrameEntity2DTouching fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    std::map<std::string, nlohmann::json> props = {};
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<7> omittedFields_{};

    static NativeFrameEntity2D fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeFrame2DCamera {
    double zoom = 1.0;
    double width{};
    double height{};
    double x{};
    double y{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<5> omittedFields_{};

    static NativeFrame2DCamera fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeFrame2DLightingOption1 {
    nlohmann::json extras = nlohmann::json::object();

    static NativeFrame2DLightingOption1 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeFrame2DLighting = std::variant<NativeGame2dSceneLighting, NativeFrame2DLightingOption1, nlohmann::json>;
NativeFrame2DLighting fromJson_NativeFrame2DLighting(const nlohmann::json& val);
nlohmann::json toJson_NativeFrame2DLighting(const NativeFrame2DLighting& val);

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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<19> omittedFields_{};

    static NativeFrame2D fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameUiFrameInsets {
    double top{};
    double right{};
    double bottom{};
    double left{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<4> omittedFields_{};

    static NativeGameUiFrameInsets fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeGameUiFrame {
    bool safeArea{};
    bool focusNavigation{};
    std::vector<NativeGameUiTreeNodesItem> nodes{};
    std::optional<std::string> focusId{};
    std::optional<NativeGameUiFrameInsets> insets{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<3> omittedFields_{};

    static NativeGameUiFrame fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<15> omittedFields_{};

    static NativeGameParticleSample fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<2> omittedFields_{};

    static NativeFrameEntity3DVisualModel fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeFrameEntity3DVisual = std::variant<NativeGameVisualPrimitive, NativeFrameEntity3DVisualModel, nlohmann::json>;
NativeFrameEntity3DVisual fromJson_NativeFrameEntity3DVisual(const nlohmann::json& val);
nlohmann::json toJson_NativeFrameEntity3DVisual(const NativeFrameEntity3DVisual& val);

struct NativeGame3dVisualOverride {
    std::array<double, 4> rotation{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<1> omittedFields_{};

    static NativeGame3dVisualOverride fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    std::map<std::string, nlohmann::json> props = {};
    std::vector<std::string> assetIds = {};
    std::vector<NativeGameBehavior> behaviors = {};
    std::optional<bool> grounded{};
    std::optional<int64_t> runtimeAge{};
    std::optional<int64_t> spawnTick{};
    std::optional<std::array<double, 3>> velocity{};
    std::optional<NativeGame3dVisualOverride> visualOverride{};
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<7> omittedFields_{};

    static NativeFrameEntity3D fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

struct NativeFrame3DCameraOption1 {
    nlohmann::json extras = nlohmann::json::object();

    static NativeFrame3DCameraOption1 fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeFrame3DCamera = std::variant<NativeGameFixedCamera, NativeFrame3DCameraOption1, nlohmann::json>;
NativeFrame3DCamera fromJson_NativeFrame3DCamera(const nlohmann::json& val);
nlohmann::json toJson_NativeFrame3DCamera(const NativeFrame3DCamera& val);

struct NativeFrame3DLighting {
    nlohmann::json extras = nlohmann::json::object();

    static NativeFrame3DLighting fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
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
    nlohmann::json extras = nlohmann::json::object();
    std::bitset<20> omittedFields_{};

    static NativeFrame3D fromJson(const nlohmann::json& obj);
    nlohmann::json toJson() const;
};

using NativeFrame = std::variant<NativeFrame2D, NativeFrame3D, nlohmann::json>;
NativeFrame fromJson_NativeFrame(const nlohmann::json& val);
nlohmann::json toJson_NativeFrame(const NativeFrame& val);

}  // namespace nodetool::game::schema
