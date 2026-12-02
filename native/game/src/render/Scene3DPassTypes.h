#pragma once
#include "NativeGameTypes.h"
#include "assets/PreparedAssets.h"
#include "core/Error.h"
#include "render/Decals3D.h"
#include <QColor>
#include <QFile>
#include <QMatrix4x4>
#include <QSize>
#include <QVarLengthArray>
#include <QVector3D>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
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
};
static_assert(sizeof(SceneInstanceData3D) == 64);

struct SceneInstancedBatch3D {
  std::size_t representativeDraw = 0;
  quint32 instanceOffsetBytes = 0;
  quint32 instanceCount = 0;
  bool cast = true;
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
};

struct SceneMesh3D {
  std::unique_ptr<QRhiBuffer> vertices;
  std::unique_ptr<QRhiBuffer> skinWeights;
  std::unique_ptr<QRhiBuffer> indices;
  int vertexCount = 0;
  int indexCount = 0;
  QVector3D center;
  std::size_t bytes = 0;
  bool dynamic = false;
  std::uint64_t lastUsedFrame = 0;
  std::uint64_t lastUsedOrder = 0;
};

struct SceneDraw3D {
  SceneMesh3D *mesh = nullptr;
  MaterialUniform3D material;
  std::string entityId;
  std::uint32_t entityPickId = 0;
  std::string base;
  std::string normal;
  std::string metallicRoughness;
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

inline QShader loadSceneShader(const char *path) {
  QFile file(QString::fromUtf8(path));
  if (!file.open(QIODevice::ReadOnly)) {
    throw Error("render", std::string("Scene shader unavailable: ") + path);
  }
  auto result = QShader::fromSerialized(file.readAll());
  if (!result.isValid()) {
    throw Error("render", "Invalid scene shader");
  }
  return result;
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
};

struct ShadowPassExecuteInput3D {
  QRhi *rhi = nullptr;
  QRhiCommandBuffer *cb = nullptr;
  QRhiBuffer *materialBuffer = nullptr;
  int materialStride = 0;
  QRhiBuffer *skinPaletteBuffer = nullptr;
  QRhiBuffer *instanceBuffer = nullptr;
  const std::map<std::string, SceneTextureEntry3D> *textures = nullptr;
  SceneSamplerCache3D *samplers = nullptr;
  const std::vector<SceneDraw3D> *draws = nullptr;
  const std::vector<SceneInstancedBatch3D> *instancedBatches = nullptr;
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
  SceneSamplerCache3D *samplers = nullptr;
  const std::vector<SceneDraw3D> *draws = nullptr;
  const std::vector<std::string> *entityIdTable = nullptr;
  bool requestReadback = false;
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
