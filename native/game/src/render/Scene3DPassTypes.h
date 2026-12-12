#pragma once
#include "NativeGameTypes.h"
#include "assets/PreparedAssets.h"
#include "core/Error.h"
#include "render/Decals3D.h"
#include "render/RenderCommon.h"
#include <QColor>
#include <QMatrix4x4>
#include <QSize>
#include <QVarLengthArray>
#include <QVector3D>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <list>
#include <map>
#include <memory>
#include <rhi/qrhi.h>
#include <rhi/qshader.h>
#include <string>
#include <tuple>
#include <vector>

namespace nodetool::game {

class Effects3D;
class Sky3D;

using SceneVec4 = std::array<float, 4>;

inline constexpr int kMaxSceneDraws = 4096;
inline constexpr int kMaxSceneShadows = 28;
inline constexpr int kMaxSceneLights = 32;
inline constexpr std::size_t kMaxGpuJoints = 128;
inline constexpr std::size_t kSkinPaletteBlockBytes =
    kMaxGpuJoints * 3 * 4 * sizeof(float);
inline constexpr int kSkinPaletteBinding = 10;
inline constexpr int kGtaoMapBinding = 11;
inline constexpr std::size_t kInitialInstanceBufferBytes = 64ULL * 1024ULL;
inline constexpr std::size_t kMaxInstanceBufferBytes =
    16ULL * 1024ULL * 1024ULL;

struct SceneVertex3D {
  float x = 0, y = 0, z = 0, nx = 0, ny = 0, nz = 0, u = 0, v = 0, r = 1, g = 1,
        b = 1, a = 1;
};

struct SceneSkinVertex3D {
  float j0 = 0, j1 = 0, j2 = 0, j3 = 0;
  float w0 = 0, w1 = 0, w2 = 0, w3 = 0;
};
static_assert(sizeof(SceneSkinVertex3D) == 32);

struct alignas(16) SceneGpuMatrix3D {
  std::array<float, 16> values{};
  SceneGpuMatrix3D() { *this = QMatrix4x4(); }
  SceneGpuMatrix3D &operator=(const QMatrix4x4 &value) {
    std::copy_n(value.constData(), 16, values.begin());
    return *this;
  }
  [[nodiscard]] QMatrix4x4 matrix() const {
    return QMatrix4x4(values.data()).transposed();
  }
  [[nodiscard]] QMatrix4x4 inverted() const { return matrix().inverted(); }
  [[nodiscard]] QVector3D map(QVector3D value) const {
    return matrix().map(value);
  }
};
static_assert(sizeof(SceneGpuMatrix3D) == 64);

struct alignas(16) SceneInstanceData3D {
  SceneGpuMatrix3D model;
  std::uint32_t entityPickId = 0;
  std::array<std::uint32_t, 3> padding{};
};
static_assert(sizeof(SceneInstanceData3D) == 80);
static_assert(offsetof(SceneInstanceData3D, entityPickId) == 64);

// Instances of one forward batch are packed shadow casters first, so the
// shadow pass draws the leading `castInstanceCount` instances of the same
// range and forward rendering draws all `instanceCount` of them.
struct SceneInstancedBatch3D {
  std::size_t representativeDraw = 0;
  quint32 instanceOffsetBytes = 0;
  quint32 instanceCount = 0;
  quint32 castInstanceCount = 0;
};

struct alignas(16) SceneUniform3D {
  SceneGpuMatrix3D viewProjection, view, inverseViewProjection;
  SceneVec4 cameraNear{}, targetFar{}, ambientCount{}, fogColorEnabled{},
      fogSettings{}, environment{}, backend{}, cascadeSplits{};
  std::array<SceneGpuMatrix3D, kMaxSceneShadows> shadowMatrices;
  std::array<SceneVec4, kMaxSceneShadows> shadowLayers{};
  std::array<SceneVec4, kMaxSceneLights> lightPositionRange{},
      lightColorIntensity{}, lightDirectionDecay{}, lightShadows{};
};
static_assert(sizeof(SceneUniform3D) == 4608);

struct alignas(16) MaterialUniform3D {
  SceneGpuMatrix3D model, normal;
  SceneVec4 baseColor{1, 1, 1, 1}, emissiveNormal{0, 0, 0, 1},
      surface{0, .8F, .5F, 0}, flags{}, sampling{};
};
static_assert(sizeof(MaterialUniform3D) == 208);

struct SceneTextureEntry3D {
  std::unique_ptr<QRhiTexture> value;
  std::size_t bytes = 0;
  std::size_t pixels = 0;
};

struct SceneMesh3D {
  std::unique_ptr<QRhiBuffer> vertices;
  std::unique_ptr<QRhiBuffer> skinWeights;
  std::unique_ptr<QRhiBuffer> indices;
  int vertexCount = 0;
  int indexCount = 0;
  // Local-space axis-aligned bounds of the vertex positions.
  QVector3D center;
  QVector3D boundsMin;
  QVector3D boundsMax;
  std::size_t bytes = 0;
  bool dynamic = false;
  std::uint64_t lastUsedFrame = 0;
  std::uint64_t lastUsedOrder = 0;
  // Dynamic meshes only: allocated vertex capacity (vertexCount is the active
  // count), position in Scene3D's LRU list, and the immutable CPU source the
  // uploaded vertices were converted from (null when not retained).
  int vertexCapacity = 0;
  std::list<std::string>::iterator lruPosition{};
  std::shared_ptr<const void> contentSource;
};

struct SceneDraw3D {
  SceneMesh3D *mesh = nullptr;
  MaterialUniform3D material;
  std::uint32_t entityPickId = 0;
  // Material textures resolved by Scene3D (never null for prepared draws).
  // They stay valid for the frame: Scene3D erases textures only between
  // frames or after clearing every draw.
  QRhiTexture *baseTexture = nullptr;
  QRhiTexture *normalTexture = nullptr;
  QRhiTexture *metallicRoughnessTexture = nullptr;
  ModelSampler baseSampler;
  ModelSampler normalSampler;
  ModelSampler metallicRoughnessSampler;
  bool cast = true;
  bool decal = false;
  bool depthWrite = true;
  bool additive = false;
  bool mirrored = false;
  bool skinned = false;
  bool cameraRelative = false;
  bool instanced = false;
  quint32 skinPaletteOffset = 0;
  float depth = 0;
  int uniform = 0;
};

using SceneSamplerKey3D = std::tuple<int, int, int, int>;

inline SceneSamplerKey3D makeSceneSamplerKey(const ModelSampler &s) {
  return {s.wrapS, s.wrapT, s.magFilter, s.minFilter};
}

inline QRhiSampler::AddressMode sceneSamplerAddressMode(int value) {
  switch (value) {
  case 33071:
    return QRhiSampler::ClampToEdge;
  case 33648:
    return QRhiSampler::Mirror;
  default:
    return QRhiSampler::Repeat;
  }
}

inline float srgbChannelToLinear(float c) {
  return c <= .04045F ? c / 12.92F : std::pow((c + .055F) / 1.055F, 2.4F);
}

inline SceneVec4 parseLinearColor(const std::string &hex, float alpha = 1.F) {
  QColor c(QString::fromStdString(hex));
  if (!c.isValid()) {
    throw Error("render", "Invalid scene color");
  }
  return {srgbChannelToLinear(static_cast<float>(c.redF())),
          srgbChannelToLinear(static_cast<float>(c.greenF())),
          srgbChannelToLinear(static_cast<float>(c.blueF())), alpha};
}

enum class SceneVertexStreams3D {
  Static,
  Skinned,
  Instanced,
  InstancedWithEntityId
};

// Vertex input layout shared by the scene passes. Binding 0 is SceneVertex3D
// (location 0 position, 1 normal when withNormal, 2 uv, 3 color). Binding 1 is
// SceneSkinVertex3D (locations 4-5) or per-instance SceneInstanceData3D
// (locations 4-7 model matrix columns, plus location 8 entityPickId for
// InstancedWithEntityId).
inline QRhiVertexInputLayout makeSceneVertexLayout(SceneVertexStreams3D streams,
                                                   bool withNormal) {
  QRhiVertexInputLayout layout;
  QVarLengthArray<QRhiVertexInputAttribute, 9> attributes;
  attributes.append({0, 0, QRhiVertexInputAttribute::Float3, 0});
  if (withNormal) {
    attributes.append(
        {0, 1, QRhiVertexInputAttribute::Float3, 3 * sizeof(float)});
  }
  attributes.append({0, 2, QRhiVertexInputAttribute::Float2, 6 * sizeof(float)});
  attributes.append({0, 3, QRhiVertexInputAttribute::Float4, 8 * sizeof(float)});
  switch (streams) {
  case SceneVertexStreams3D::Static:
    layout.setBindings({{sizeof(SceneVertex3D)}});
    break;
  case SceneVertexStreams3D::Skinned:
    layout.setBindings({{sizeof(SceneVertex3D)}, {sizeof(SceneSkinVertex3D)}});
    attributes.append({1, 4, QRhiVertexInputAttribute::Float4, 0});
    attributes.append(
        {1, 5, QRhiVertexInputAttribute::Float4, 4 * sizeof(float)});
    break;
  case SceneVertexStreams3D::Instanced:
  case SceneVertexStreams3D::InstancedWithEntityId:
    layout.setBindings(
        {{sizeof(SceneVertex3D)},
         {sizeof(SceneInstanceData3D), QRhiVertexInputBinding::PerInstance, 1}});
    for (int column = 0; column < 4; ++column) {
      attributes.append({1, 4 + column, QRhiVertexInputAttribute::Float4,
                         static_cast<quint32>(column * 4 * sizeof(float))});
    }
    if (streams == SceneVertexStreams3D::InstancedWithEntityId) {
      attributes.append(
          {1, 8, QRhiVertexInputAttribute::UInt,
           static_cast<quint32>(offsetof(SceneInstanceData3D, entityPickId))});
    }
    break;
  }
  layout.setAttributes(attributes.cbegin(), attributes.cend());
  return layout;
}

// Thread affinity: Qt RHI render thread only.
class SceneSamplerCache3D {
public:
  QRhiSampler *getOrCreate(QRhi *rhi, const ModelSampler &source) {
    const auto key = makeSceneSamplerKey(source);
    auto found = samplers_.find(key);
    if (found != samplers_.end()) {
      return found->second.get();
    }
    const bool nearest = source.minFilter == 9728 || source.minFilter == 9984 ||
                         source.minFilter == 9986;
    const auto mip = source.minFilter < 9984
                         ? QRhiSampler::None
                         : (source.minFilter == 9984 || source.minFilter == 9985
                                ? QRhiSampler::Nearest
                                : QRhiSampler::Linear);
    auto value = std::unique_ptr<QRhiSampler>(rhi->newSampler(
        source.magFilter == 9728 ? QRhiSampler::Nearest : QRhiSampler::Linear,
        nearest ? QRhiSampler::Nearest : QRhiSampler::Linear, mip,
        sceneSamplerAddressMode(source.wrapS),
        sceneSamplerAddressMode(source.wrapT)));
    if (!value->create()) {
      throw Error("render", "Scene material sampler creation failed");
    }
    auto *result = value.get();
    samplers_.emplace(key, std::move(value));
    return result;
  }

  void clear() { samplers_.clear(); }

private:
  std::map<SceneSamplerKey3D, std::unique_ptr<QRhiSampler>> samplers_;
};

struct ShadowPassPlanInput3D {
  QRhi *rhi = nullptr;
  const schema::NativeGameEnvironment3D *environment = nullptr;
  const std::vector<const schema::NativeFrameEntity3D *> *orderedEntities =
      nullptr;
  QMatrix4x4 view;
  QMatrix4x4 projection;
  const DecalTransforms3D *worldTransforms = nullptr;
  QRhiResourceUpdateBatch *updates = nullptr;
  // Profile policy: false plans no point-light shadow maps while keeping the
  // lights themselves (and their packed indices) unchanged.
  bool localPointShadowsEnabled = true;
};

struct ShadowPassExecuteInput3D {
  QRhi *rhi = nullptr;
  QRhiCommandBuffer *cb = nullptr;
  QRhiBuffer *materialBuffer = nullptr;
  int materialStride = 0;
  QRhiBuffer *skinPaletteBuffer = nullptr;
  QRhiBuffer *instanceBuffer = nullptr;
  const std::map<std::string, SceneTextureEntry3D> *textures = nullptr;
  // Shared base map bound for every material that is not alpha-masked.
  QRhiTexture *whiteTexture = nullptr;
  SceneSamplerCache3D *samplers = nullptr;
  const std::vector<SceneDraw3D> *draws = nullptr;
  const std::vector<SceneInstancedBatch3D> *instancedBatches = nullptr;
  // CPU copy of the uploaded instance stream (indexed by
  // instanceOffsetBytes / sizeof(SceneInstanceData3D)). Enables whole-batch
  // caster culling per shadow target; null draws every batch unculled.
  const std::vector<SceneInstanceData3D> *instanceData = nullptr;
};

struct ShadowPassStats3D {
  std::size_t drawCalls = 0;
  std::size_t triangles = 0;
};

struct PrepassInput3D {
  QRhi *rhi = nullptr;
  QRhiCommandBuffer *cb = nullptr;
  QSize size;
  QMatrix4x4 viewProjection;
  QRhiBuffer *skinPaletteBuffer = nullptr;
  const std::map<std::string, SceneTextureEntry3D> *textures = nullptr;
  // Shared base map bound for every material that is not alpha-masked.
  QRhiTexture *whiteTexture = nullptr;
  SceneSamplerCache3D *samplers = nullptr;
  const std::vector<SceneDraw3D> *draws = nullptr;
  const std::vector<std::string> *entityIdTable = nullptr;
  bool requestReadback = false;
  // False renders depth only (no R32UI attachment, no per-draw ID uniforms,
  // readback ignored), for frames that need prepass depth for GTAO alone.
  // That mode needs materialBuffer (already holding this frame's materials);
  // without it the pass falls back to writing entity IDs.
  bool writeEntityIds = true;
  QRhiBuffer *materialBuffer = nullptr;
  int materialStride = 0;
  // Both depth-only and entity-ID modes draw eligible batches instanced;
  // instanced members are skipped from the non-instanced loop.
  QRhiBuffer *instanceBuffer = nullptr;
  const std::vector<SceneInstancedBatch3D> *instancedBatches = nullptr;
};

struct PrepassOutput3D {
  QRhiTexture *entityIdTexture = nullptr;
  QRhiTexture *depthTexture = nullptr;
  std::size_t drawCalls = 0;
  std::size_t triangles = 0;
};

struct GtaoPassInput3D {
  QRhi *rhi = nullptr;
  QRhiCommandBuffer *cb = nullptr;
  QSize size;
  QRhiTexture *depthTexture = nullptr;
  bool depthIsLinear = false;
  float fovDegrees = 60.0F;
  float nearPlane = 0.05F;
  float farPlane = 10000.0F;
  float radius = 1.25F;
  float strength = 1.35F;
  float falloffStart = 0.6F;
};

struct GtaoPassOutput3D {
  QRhiTexture *aoTexture = nullptr;
  QSize targetSize;
  std::size_t textureBytes = 0;
  std::size_t passCount = 0;
};

struct ForwardPbrPassInput3D {
  QRhi *rhi = nullptr;
  QRhiCommandBuffer *cb = nullptr;
  QSize size;
  QColor backgroundColor;
  QRhiBuffer *sceneBuffer = nullptr;
  QRhiBuffer *materialBuffer = nullptr;
  int materialStride = 0;
  QRhiBuffer *skinPaletteBuffer = nullptr;
  QRhiBuffer *instanceBuffer = nullptr;
  QRhiTexture *directionalDepth = nullptr;
  QRhiTexture *pointDepth = nullptr;
  QRhiTexture *skyEnvironment = nullptr;
  QRhiSampler *skySampler = nullptr;
  QRhiTexture *dfgTexture = nullptr;
  QRhiTexture *gtaoTexture = nullptr;
  QRhiSampler *clampSampler = nullptr;
  QRhiSampler *shadowSampler = nullptr;
  const std::map<std::string, SceneTextureEntry3D> *textures = nullptr;
  // Fallback for a missing sky environment or GTAO texture.
  QRhiTexture *whiteTexture = nullptr;
  SceneSamplerCache3D *samplers = nullptr;
  std::vector<SceneDraw3D> *draws = nullptr;
  const std::vector<SceneInstancedBatch3D> *instancedBatches = nullptr;
  Sky3D *sky = nullptr;
  Effects3D *effects = nullptr;
};

struct ForwardPbrPassOutput3D {
  QRhiTexture *hdrTexture = nullptr;
  QRhiTexture *linearDepthTexture = nullptr;
  QRhiTexture *depthTexture = nullptr;
  std::size_t drawCalls = 0;
  std::size_t triangles = 0;
  std::size_t pipelineCount = 0;
};

} // namespace nodetool::game
