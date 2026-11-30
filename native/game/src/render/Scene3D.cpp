#include "Scene3D.h"
#include "SelectedModelNodes.h"
#include "Decals3D.h"
#include "Effects3D.h"
#include "PostFX3D.h"
#include "Sky3D.h"
#include <QBuffer>
#include <QColor>
#include <QFile>
#include <QImageReader>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMatrix4x4>
#include <QQuaternion>
#include <QVector3D>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <iomanip>
#include <limits>
#include <locale>
#include <numbers>
#include <qfloat16.h>
#include <rhi/qshader.h>
#include <set>
#include <sstream>
#include <string_view>
#include <tuple>
#include <vector>

namespace nodetool::game {
namespace {
using V4 = std::array<float, 4>;
constexpr int MaxDraws = 4096, MaxShadows = 28, MaxLights = 32;
constexpr std::size_t MeshByteBudget = 128 * 1024 * 1024,
                      DynamicMeshByteBudget = 32ULL * 1024ULL * 1024ULL,
                      MaxDynamicMeshEntries = 256,
                      TexturePixelBudget = 64 * 1024 * 1024,
                      TextureByteBudget = 256 * 1024 * 1024;
constexpr std::uint64_t PostFXMaxTargetBytes = 512ULL * 1024 * 1024;
struct Vertex3D {
  float x, y, z, nx, ny, nz, u, v, r = 1, g = 1, b = 1, a = 1;
};
struct alignas(16) GpuMatrix {
  std::array<float, 16> values{};
  GpuMatrix() { *this = QMatrix4x4(); }
  GpuMatrix &operator=(const QMatrix4x4 &value) {
    std::copy_n(value.constData(), 16, values.begin());
    return *this;
  }
  QMatrix4x4 matrix() const { return QMatrix4x4(values.data()).transposed(); }
  QMatrix4x4 inverted() const { return matrix().inverted(); }
  QVector3D map(QVector3D value) const { return matrix().map(value); }
};
static_assert(sizeof(GpuMatrix) == 64);
struct alignas(16) SceneUniform {
  GpuMatrix viewProjection, view, inverseViewProjection;
  V4 cameraNear{}, targetFar{}, ambientCount{}, fogColorEnabled{},
      fogSettings{}, environment{}, backend{}, cascadeSplits{};
  std::array<GpuMatrix, MaxShadows> shadowMatrices;
  std::array<V4, MaxShadows> shadowLayers{};
  std::array<V4, MaxLights> lightPositionRange{}, lightColorIntensity{},
      lightDirectionDecay{}, lightShadows{};
};
struct alignas(16) MaterialUniform {
  GpuMatrix model, normal;
  V4 baseColor{1, 1, 1, 1}, emissiveNormal{0, 0, 0, 1}, surface{0, .8F, .5F, 0},
      flags{}, sampling{};
};
struct alignas(16) CopyUniform {
  GpuMatrix correction;
  V4 parameters{};
};
static_assert(sizeof(SceneUniform) == 4608);
static_assert(sizeof(MaterialUniform) == 208);
static_assert(sizeof(CopyUniform) == 80);
QVector3D vector(const std::array<double, 3> &value) {
  return {static_cast<float>(value[0]), static_cast<float>(value[1]),
          static_cast<float>(value[2])};
}
QMatrix4x4 matrix(const schema::NativeGameTransform &t) {
  QMatrix4x4 m;
  m.translate(vector(t.position));
  m.rotate(QQuaternion(static_cast<float>(t.rotation[3]),
                       static_cast<float>(t.rotation[0]),
                       static_cast<float>(t.rotation[1]),
                       static_cast<float>(t.rotation[2])));
  m.scale(vector(t.scale));
  return m;
}
QMatrix4x4 matrix(const Matrix4 &value) {
  return QMatrix4x4(value.data()).transposed();
}
float linear(float c) {
  return c <= .04045F ? c / 12.92F : std::pow((c + .055F) / 1.055F, 2.4F);
}
V4 color(const std::string &hex, float alpha = 1.F) {
  QColor c(QString::fromStdString(hex));
  if (!c.isValid()) {
    throw Error("render", "Invalid scene color");
  }
  return {linear(static_cast<float>(c.redF())),
          linear(static_cast<float>(c.greenF())),
          linear(static_cast<float>(c.blueF())), alpha};
}
QShader shader(const char *path) {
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
QImage decode(const ModelImage &source) {
  QByteArray bytes(reinterpret_cast<const char *>(source.bytes.data()),
                   qsizetype(source.bytes.size()));
  QBuffer buffer(&bytes);
  buffer.open(QIODevice::ReadOnly);
  QImageReader reader(&buffer);
  const auto dimensions = reader.size();
  if (!dimensions.isValid() || dimensions.width() > 8192 ||
      dimensions.height() > 8192 ||
      qint64(dimensions.width()) * dimensions.height() > 16'777'216) {
    throw Error("resource_limit", "Scene image exceeds decoded pixel budget");
  }
  const auto image = reader.read();
  if (image.isNull() || image.size() != dimensions) {
    throw Error("asset", "Scene image decode failed");
  }
  return image.convertToFormat(QImage::Format_RGBA8888);
}
QRhiSampler::AddressMode address(int value) {
  switch (value) {
  case 33071:
    return QRhiSampler::ClampToEdge;
  case 33648:
    return QRhiSampler::Mirror;
  default:
    return QRhiSampler::Repeat;
  }
}
using SamplerKey = std::tuple<int, int, int, int>;
SamplerKey samplerKey(const ModelSampler &s) {
  return {s.wrapS, s.wrapT, s.magFilter, s.minFilter};
}
MaterialUniform material(const ModelMaterial &source, const QMatrix4x4 &model,
                         bool receiveShadow) {
  MaterialUniform result;
  result.model = model;
  result.normal = model.inverted().transposed();
  result.baseColor = source.color;
  result.emissiveNormal = {source.emissive[0] * source.emissiveStrength,
                           source.emissive[1] * source.emissiveStrength,
                           source.emissive[2] * source.emissiveStrength, source.normalScale};
  result.surface = {source.metallic, source.roughness, source.alphaCutoff,
                    source.alphaMode == "BLEND"  ? 2.F
                    : source.alphaMode == "MASK" ? 1.F
                                                 : 0.F};
  result.flags = {source.normalImage >= 0 ? 1.F : 0.F,
                  receiveShadow ? 1.F : 0.F, source.doubleSided ? 1.F : 0.F, 0};
  const auto linearMip = [](const ModelSampler &sampler) {
    return sampler.magFilter == 9729 &&
           (sampler.minFilter == 9985 || sampler.minFilter == 9987);
  };
  result.sampling = {
      source.image >= 0 && linearMip(source.baseColorSampler) ? 1.F : 0.F,
      source.normalImage >= 0 && linearMip(source.normalSampler) ? 1.F : 0.F,
      source.metallicRoughnessImage >= 0 ? 1.F : 0.F,
      source.metallicRoughnessImage >= 0 && linearMip(source.metallicRoughnessSampler) ? 1.F : 0.F};

  return result;
}
ModelMaterial primitiveMaterial(const schema::NativeGameVisualPrimitive &visual) {
  ModelMaterial result;
  result.metallic = 0;
  result.roughness = .8F;
  if (visual.material.has_value()) {
    const auto &m = *visual.material;
    result.color = color(m.color, static_cast<float>(m.opacity));
    result.metallic = static_cast<float>(m.metalness);
    result.roughness = static_cast<float>(m.roughness);
    if (m.emissive.has_value()) {
      auto c = color(*m.emissive);
      result.emissive = {c[0], c[1], c[2]};
    }
    switch (m.alphaMode) {
    case schema::NativeGameMaterial3DAlphaMode::Blend:
      result.alphaMode = "BLEND";
      break;
    case schema::NativeGameMaterial3DAlphaMode::Mask:
      result.alphaMode = "MASK";
      break;
    case schema::NativeGameMaterial3DAlphaMode::Opaque:
    default:
      result.alphaMode = "OPAQUE";
      break;
    }
    result.alphaCutoff = static_cast<float>(m.alphaCutoff);
  } else {
    for (std::size_t i = 0; i < 4; ++i) {
      result.color[i] = static_cast<float>(visual.color[i]);
    }
  }
  return result;
}
schema::NativeGameFixedCamera
resolveCamera3D(const schema::NativeGame3dDocument &document,
                const schema::NativeFrame3D &frame) {
  if (!frame.omittedFields_.test(17)) {
    if (const auto *fc =
            std::get_if<schema::NativeGameFixedCamera>(&frame.camera)) {
      if (!fc->omittedFields_.all() || fc->up.has_value() ||
          fc->near.has_value() || fc->far.has_value()) {
        return *fc;
      }
    }
  }
  if (document.camera.has_value()) {
    if (const auto *fc =
            std::get_if<schema::NativeGameFixedCamera>(&*document.camera)) {
      return *fc;
    }
    if (const auto *fp =
            std::get_if<schema::NativeGameFirstPersonCamera>(&*document.camera)) {
      schema::NativeGameFixedCamera fallback;
      fallback.fov = fp->fov;
      fallback.near = fp->near;
      fallback.far = fp->far;
      return fallback;
    }
  }
  return {};
}
std::string jsonQuote(std::string_view text) {
  std::string out;
  out.reserve(text.size() + 2);
  out.push_back('"');
  for (const unsigned char ch : text) {
    switch (ch) {
    case '"':
      out += "\\\"";
      break;
    case '\\':
      out += "\\\\";
      break;
    case '\b':
      out += "\\b";
      break;
    case '\f':
      out += "\\f";
      break;
    case '\n':
      out += "\\n";
      break;
    case '\r':
      out += "\\r";
      break;
    case '\t':
      out += "\\t";
      break;
    default:
      if (ch < 0x20) {
        char buf[7];
        std::snprintf(buf, sizeof(buf), "\\u%04x", ch);
        out += buf;
      } else {
        out.push_back(static_cast<char>(ch));
      }
      break;
    }
  }
  out.push_back('"');
  return out;
}
std::string jsonStringArray(const std::vector<std::string> &items) {
  std::string out = "[";
  for (std::size_t i = 0; i < items.size(); ++i) {
    if (i > 0) {
      out.push_back(',');
    }
    out += jsonQuote(items[i]);
  }
  out.push_back(']');
  return out;
}
std::string formatCameraJson(const schema::NativeGameFixedCamera &cam) {
  std::ostringstream ss;
  ss.imbue(std::locale::classic());
  ss << std::setprecision(17);
  ss << "{\"position\":[" << cam.position[0] << ',' << cam.position[1] << ','
     << cam.position[2] << "],\"target\":[" << cam.target[0] << ','
     << cam.target[1] << ',' << cam.target[2] << "],\"fov\":" << cam.fov;
  if (cam.up.has_value()) {
    ss << ",\"up\":[" << (*cam.up)[0] << ',' << (*cam.up)[1] << ','
       << (*cam.up)[2] << ']';
  }
  if (cam.near.has_value()) {
    ss << ",\"near\":" << *cam.near;
  }
  if (cam.far.has_value()) {
    ss << ",\"far\":" << *cam.far;
  }
  ss << '}';
  return ss.str();
}
std::uint64_t computePostFXTargetBytes(QSize size) {
  std::uint64_t bytes = 160ULL * 560 * 4 + 66ULL * 33 * 4;
  QSize mip((size.width() + 1) / 2, (size.height() + 1) / 2);
  bytes += 2ULL * std::uint64_t(mip.width()) * std::uint64_t(mip.height()) * 8ULL;
  for (int i = 0; i < 5; ++i) {
    bytes += 2ULL * std::uint64_t(mip.width()) * std::uint64_t(mip.height()) * 8ULL;
    mip = QSize((mip.width() + 1) / 2, (mip.height() + 1) / 2);
  }
  const auto full = std::uint64_t(size.width()) * std::uint64_t(size.height());
  bytes += full * (5ULL * 8ULL + 4ULL);
  return bytes;
}
void triangle(std::vector<Vertex3D> &vertices, QVector3D a, QVector3D b,
              QVector3D c) {
  const auto n = QVector3D::normal(b - a, c - a);
  vertices.push_back({a.x(), a.y(), a.z(), n.x(), n.y(), n.z(), 0, 0});
  vertices.push_back({b.x(), b.y(), b.z(), n.x(), n.y(), n.z(), 0, 0});
  vertices.push_back({c.x(), c.y(), c.z(), n.x(), n.y(), n.z(), 0, 0});
}
std::vector<Vertex3D> primitive(const std::string &shape) {
  std::vector<Vertex3D> result;
  if (shape == "box") {
    const std::array<QVector3D, 8> p = {QVector3D(-.5F, -.5F, -.5F),
                                        {.5F, -.5F, -.5F},
                                        {.5F, .5F, -.5F},
                                        {-.5F, .5F, -.5F},
                                        {-.5F, -.5F, .5F},
                                        {.5F, -.5F, .5F},
                                        {.5F, .5F, .5F},
                                        {-.5F, .5F, .5F}};
    constexpr std::array<int, 36> index = {0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
                                           0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2,
                                           0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5};
    for (std::size_t i = 0; i < index.size(); i += 3) {
      triangle(result, p[index[i]], p[index[i + 1]], p[index[i + 2]]);
    }
  } else {
    constexpr int rings = 16, segments = 24;
    const auto point = [&](int ring, int segment) {
      const float latitude = -std::numbers::pi_v<float> / 2 +
                             std::numbers::pi_v<float> * ring / rings,
                  longitude =
                      2 * std::numbers::pi_v<float> * segment / segments;
      float y = .5F * std::sin(latitude);
      if (shape == "capsule") {
        y += y >= 0 ? .25F : -.25F;
      }
      return QVector3D(.5F * std::cos(latitude) * std::cos(longitude), y,
                       .5F * std::cos(latitude) * std::sin(longitude));
    };
    for (int y = 0; y < rings; ++y) {
      for (int x = 0; x < segments; ++x) {
        triangle(result, point(y, x), point(y + 1, x), point(y + 1, x + 1));
        triangle(result, point(y, x), point(y + 1, x + 1), point(y, x + 1));
      }
    }
  }
  return result;
}
} // namespace

struct Scene3D::State {
  QRhi *rhi = nullptr;
  QSize size;
  int outputSamples = 0;
  std::unique_ptr<QRhiBuffer> sceneBuffer, materialBuffer, passBuffer,
      copyBuffer;
  int materialStride = 0, passStride = 0;
  std::unique_ptr<QRhiTexture> hdr, linearDepth, depth, directionalDepth,
      pointDepth, dfg, hud;
  std::unique_ptr<QRhiTextureRenderTarget> hdrTarget, transparentTarget;
  std::unique_ptr<QRhiRenderPassDescriptor> hdrPass, transparentPass;
  std::unique_ptr<QRhiSampler> clampSampler, shadowSampler;
  struct Texture {
    std::unique_ptr<QRhiTexture> value;
  };
  struct Mesh {
    std::unique_ptr<QRhiBuffer> vertices, indices;
    int vertexCount = 0, indexCount = 0;
    QVector3D center;
    std::size_t bytes = 0;
    bool dynamic = false;
    std::uint64_t lastUsedFrame = 0;
    std::uint64_t lastUsedOrder = 0;
  };
  std::map<std::string, Texture> textures;
  std::map<const ModelImage *, std::string> imageKeys;
  std::map<SamplerKey, std::unique_ptr<QRhiSampler>> samplers;
  std::map<std::string, Mesh> meshes;
  std::map<std::string, std::unique_ptr<QRhiShaderResourceBindings>> bindings;
  std::map<int, std::unique_ptr<QRhiGraphicsPipeline>> pipelines;
  std::unique_ptr<QRhiGraphicsPipeline> copyPipeline, hudPipeline;
  std::unique_ptr<QRhiShaderResourceBindings> copyBindings, hudBindings;
  std::shared_ptr<const SceneModels3D> models;
  std::shared_ptr<const RenderImages> images;
  std::size_t meshBytes = 0, dynamicMeshBytes = 0, dynamicMeshCount = 0,
              dynamicMeshAllocations = 0, texturePixels = 0, textureBytes = 0;
  std::uint64_t frameIndex = 0, dynamicAccessOrder = 0;
  bool defaultsUploaded = false;
  QRhiTexture *copiedTexture = nullptr;
  PostFX3D post;
  Sky3D sky;
  QRhiTexture *skyTexture = nullptr;
  struct SkyCacheKey {
    float turbidity = 0, rayleigh = 0;
    std::string groundColor;
    float sunX = 0, sunY = 0, sunZ = 0;
    bool operator==(const SkyCacheKey &) const = default;
  };
  std::optional<SkyCacheKey> lastSkyKey;
  std::size_t skyBuilds = 0;
  Decals3D decals;
  Effects3D effects;
  struct DynamicCacheScope {
    std::string documentId;
    std::int64_t documentRevision = 0;
    std::string sceneId;
    std::int64_t generation = 0;
    bool operator==(const DynamicCacheScope &) const = default;
  };
  std::optional<DynamicCacheScope> dynamicCacheScope;
  struct Draw {
    Mesh *mesh = nullptr;
    MaterialUniform material;
    std::string base, normal, metallicRoughness;
    ModelSampler baseSampler, normalSampler, metallicRoughnessSampler;
    bool cast = true, decal = false, depthWrite = true, additive = false,
         mirrored = false;
    float depth = 0;
    int uniform = 0;
  };
  std::vector<Draw> draws;
  struct ShadowTarget {
    std::unique_ptr<QRhiTextureRenderTarget> target;
    QMatrix4x4 matrix;
    int uniform = 0;
  };
  std::vector<ShadowTarget> directionalTargets, pointTargets;
  std::unique_ptr<QRhiRenderPassDescriptor> shadowPass;
  std::map<std::string, std::unique_ptr<QRhiShaderResourceBindings>>
      shadowBindings;
  std::map<int, std::unique_ptr<QRhiGraphicsPipeline>> shadowPipelines;
  int directionalSize = 1, pointSize = 1;
  std::vector<QMatrix4x4> shadowMatrices;
  void shadowTargets(int directionalCount, int pointCount, int mapSize) {
    const int localSize = std::min(1024, mapSize);
    if (int(directionalTargets.size()) == directionalCount &&
        int(pointTargets.size()) == pointCount && directionalSize == mapSize &&
        pointSize == localSize) {
      return;
    }
    pipelines.clear();
    bindings.clear();
    shadowPipelines.clear();
    shadowBindings.clear();
    directionalTargets.clear();
    pointTargets.clear();
    shadowPass.reset();
    directionalSize = mapSize;
    pointSize = localSize;
    directionalDepth.reset(
        rhi->newTextureArray(QRhiTexture::D32F, std::max(1, directionalCount),
                             {mapSize, mapSize}, 1, QRhiTexture::RenderTarget));
    pointDepth.reset(rhi->newTextureArray(
        QRhiTexture::D32F, std::max(1, pointCount), {localSize, localSize}, 1,
        QRhiTexture::RenderTarget));
    if (!directionalDepth->create() || !pointDepth->create()) {
      throw Error("render", "Scene shadow arrays allocation failed");
    }
    const auto create = [&](auto &targets, QRhiTexture *texture, int count) {
      for (int layer = 0; layer < count; ++layer) {
        QRhiTextureRenderTargetDescription description;
        description.setDepthTexture(texture);
        description.setDepthLayer(layer);
        ShadowTarget result;
        result.target.reset(rhi->newTextureRenderTarget(description));
        if (!shadowPass) {
          shadowPass.reset(result.target->newCompatibleRenderPassDescriptor());
        }
        result.target->setRenderPassDescriptor(shadowPass.get());
        if (!result.target->create()) {
          throw Error("render", "Scene shadow layer target creation failed");
        }
        targets.push_back(std::move(result));
      }
    };
    create(directionalTargets, directionalDepth.get(), directionalCount);
    create(pointTargets, pointDepth.get(), pointCount);
  }
  void planShadows(
      SceneUniform &scene, const schema::NativeGameEnvironment3D &environment,
      const std::vector<const schema::NativeFrameEntity3D *> &orderedEntities,
      const QMatrix4x4 &view, const QMatrix4x4 &projection,
      const DecalTransforms3D &world, QRhiResourceUpdateBatch *updates) {
    shadowMatrices.clear();
    const auto &settings = environment.shadows;
    if (environment.omittedFields_.test(2) || !settings.enabled) {
      return;
    }
    const bool hasCascades = settings.cascades.has_value();
    const int cascadeCount =
        (hasCascades && !settings.cascades->omittedFields_.test(0))
            ? static_cast<int>(settings.cascades->count)
            : 1;
    int directionalCount = 0, pointCount = 0, directionalCasters = 0;
    for (const auto *entry : orderedEntities) {
      const auto &entity = *entry;
      if (!entity.light3d.has_value()) {
        continue;
      }
      if (const auto *dir = std::get_if<schema::NativeGameLight3DDirectional>(
              &*entity.light3d)) {
        if (!dir->castShadow) {
          continue;
        }
        directionalCount += cascadeCount;
        ++directionalCasters;
      } else if (const auto *pt = std::get_if<schema::NativeGameLight3DPoint>(
                     &*entity.light3d)) {
        if (!pt->castShadow.value_or(false)) {
          continue;
        }
        pointCount += 6;
      }
    }
    if (directionalCasters > 1 || directionalCount > 4 || pointCount > 24) {
      throw Error("resource_limit", "Scene shadow caster budget exceeded");
    }
    int mapSize = 1024;
    if (!settings.omittedFields_.test(1)) {
      if (const auto *ms = std::get_if<int64_t>(&settings.mapSize);
          ms && *ms > 0) {
        mapSize = static_cast<int>(*ms);
      }
    }
    shadowTargets(directionalCount, pointCount, mapSize);
    const float near = scene.cameraNear[3];
    const float maxCascadeDist =
        (hasCascades && !settings.cascades->omittedFields_.test(2))
            ? static_cast<float>(settings.cascades->maxDistance)
            : scene.targetFar[3];
    const float far = std::min(scene.targetFar[3], maxCascadeDist);
    const float split =
        (hasCascades && !settings.cascades->omittedFields_.test(1))
            ? static_cast<float>(settings.cascades->split)
            : .5F;
    for (int i = 0; i < cascadeCount; ++i) {
      const float fraction = float(i + 1) / cascadeCount;
      scene.cascadeSplits[i] = (near + (far - near) * fraction) * (1 - split) +
                               near * std::pow(far / near, fraction) * split;
    }
    const auto inverseView = view.inverted();
    int lightIndex = 0, directionalLayer = 0, pointLayer = 0;
    const auto append = [&](QMatrix4x4 matrix, int layer, bool point,
                            float bias) {
      const int index = int(shadowMatrices.size());
      shadowMatrices.push_back(matrix);
      // Shaders map clip y to texture v as y*.5+.5. Where clip y points up
      // but texture rows start at the top (Metal, D3D), sample mirrored rows.
      QMatrix4x4 sampling;
      if (rhi->isYUpInNDC() && !rhi->isYUpInFramebuffer()) {
        sampling.scale(1, -1, 1);
      }
      scene.shadowMatrices[index] = sampling * matrix;
      scene.shadowLayers[index] = {float(layer), point ? 1.F : 0.F,
                                   1.F / (point ? pointSize : directionalSize),
                                   bias};
      auto &target = (point ? pointTargets : directionalTargets).at(layer);
      target.matrix = matrix;
      target.uniform = index;
    };
    const float shadowExtent =
        (!settings.omittedFields_.test(2) && settings.extent > 0.0)
            ? static_cast<float>(settings.extent)
            : 20.F;
    for (const auto *entry : orderedEntities) {
      const auto &entity = *entry;
      if (!entity.light3d.has_value()) {
        continue;
      }
      const auto *dir =
          std::get_if<schema::NativeGameLight3DDirectional>(&*entity.light3d);
      const auto *pt =
          std::get_if<schema::NativeGameLight3DPoint>(&*entity.light3d);
      const bool castsShadow =
          dir ? dir->castShadow : (pt ? pt->castShadow.value_or(false) : false);
      if (!castsShadow) {
        ++lightIndex;
        continue;
      }
      const bool point = pt != nullptr;
      const auto lightWorld = world.at(entity.id);
      const auto position = lightWorld.map(QVector3D());
      const auto direction = lightWorld.mapVector({0, 0, 1}).normalized();
      scene.lightShadows[lightIndex][0] = float(shadowMatrices.size());
      scene.lightShadows[lightIndex][1] = point ? 6.F : float(cascadeCount);
      if (point) {
        constexpr std::array<std::array<float, 3>, 6> directions = {
            {{1, 0, 0},
             {-1, 0, 0},
             {0, 1, 0},
             {0, -1, 0},
             {0, 0, 1},
             {0, 0, -1}}};
        constexpr std::array<std::array<float, 3>, 6> ups = {{{0, -1, 0},
                                                              {0, -1, 0},
                                                              {0, 0, 1},
                                                              {0, 0, -1},
                                                              {0, -1, 0},
                                                              {0, -1, 0}}};
        const float range = static_cast<float>(pt->range);
        const float bias = static_cast<float>(pt->shadowBias.value_or(0.0));
        QMatrix4x4 perspective;
        perspective.perspective(90, 1, std::min(.1F, range / 100), range);
        for (int face = 0; face < 6; ++face) {
          QMatrix4x4 look;
          look.lookAt(position,
                      position + QVector3D(directions[face][0],
                                           directions[face][1],
                                           directions[face][2]),
                      QVector3D(ups[face][0], ups[face][1], ups[face][2]));
          append(rhi->clipSpaceCorrMatrix() * perspective * look, pointLayer++,
                 true, bias);
        }
      } else {
        const float bias = static_cast<float>(dir->shadowBias.value_or(0.0));
        for (int c = 0; c < cascadeCount; ++c) {
          QMatrix4x4 look, ortho;
          if (cascadeCount == 1) {
            look.lookAt(position, position - direction,
                        std::abs(direction.y()) > .99F ? QVector3D(0, 0, 1)
                                                       : QVector3D(0, 1, 0));
            ortho.ortho(-shadowExtent, shadowExtent, -shadowExtent,
                        shadowExtent, .1F, shadowExtent * 4);
          } else {
            const float start = c == 0 ? near : scene.cascadeSplits[c - 1],
                        end = scene.cascadeSplits[c];
            std::array<QVector3D, 8> corners;
            int k = 0;
            for (const float distance : {start, end}) {
              for (int y : {-1, 1}) {
                for (int x : {-1, 1}) {
                  corners[k++] = inverseView.map(
                      {x * distance / projection(0, 0),
                       y * distance / projection(1, 1), -distance});
                }
              }
            }
            // Match GameCascadedShadows3D's diagonal extent and light-space
            // placement. Bounds are rounded to a full texel before snapping.
            const float diagonal = std::max((corners[4] - corners[7]).length(),
                                            (corners[4] - corners[3]).length());
            const float radius =
                std::ceil(diagonal * .5F * directionalSize) / directionalSize;
            const auto up = std::abs(direction.y()) > .999F
                                ? QVector3D(0, 0, 1)
                                : QVector3D(0, 1, 0);
            QMatrix4x4 orientation;
            orientation.lookAt({}, -direction, up);
            auto minimum = orientation.map(corners[0]), maximum = minimum;
            for (const auto &corner : corners) {
              const auto lightSpace = orientation.map(corner);
              for (int axis = 0; axis < 3; ++axis) {
                minimum[axis] = std::min(minimum[axis], lightSpace[axis]);
                maximum[axis] = std::max(maximum[axis], lightSpace[axis]);
              }
            }
            auto center = (minimum + maximum) * .5F;
            const float margin = std::max(100.F, far),
                        texel = 2 * radius / directionalSize;
            center.setZ(maximum.z() + margin);
            center.setX(std::floor(center.x() / texel) * texel);
            center.setY(std::floor(center.y() / texel) * texel);
            const auto lightPos = orientation.inverted().map(center);
            look.lookAt(lightPos, lightPos - direction, up);
            ortho.ortho(-radius, radius, -radius, radius, 1, margin + far * 4);
          }
          append(rhi->clipSpaceCorrMatrix() * ortho * look, directionalLayer++,
                 false, bias);
        }
      }
      ++lightIndex;
    }
    QByteArray passes(int(shadowMatrices.size()) * passStride, 0);
    for (std::size_t i = 0; i < shadowMatrices.size(); ++i) {
      std::memcpy(passes.data() + i * passStride, shadowMatrices[i].constData(),
                  64);
    }
    if (!passes.isEmpty()) {
      updates->updateDynamicBuffer(passBuffer.get(), 0, passes.size(),
                                   passes.constData());
    }
  }
  QRhiShaderResourceBindings *shadowBinding(const Draw &draw) {
    const std::string key = draw.base + ":" +
                            std::to_string(draw.baseSampler.wrapS) + ":" +
                            std::to_string(draw.baseSampler.wrapT) + ":" +
                            std::to_string(draw.baseSampler.minFilter) + ":" +
                            std::to_string(draw.baseSampler.magFilter);
    if (shadowBindings.contains(key)) {
      return shadowBindings.at(key).get();
    }
    auto value = std::unique_ptr<QRhiShaderResourceBindings>(
        rhi->newShaderResourceBindings());
    value->setBindings(
        {QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
             1,
             QRhiShaderResourceBinding::VertexStage |
                 QRhiShaderResourceBinding::FragmentStage,
             materialBuffer.get(), sizeof(MaterialUniform)),
         QRhiShaderResourceBinding::sampledTexture(
             2, QRhiShaderResourceBinding::FragmentStage,
             textures.at(draw.base).value.get(), sampler(draw.baseSampler)),
         QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
             8, QRhiShaderResourceBinding::VertexStage, passBuffer.get(), 64)});
    if (!value->create()) {
      throw Error("render", "Scene shadow bindings creation failed");
    }
    return shadowBindings.emplace(key, std::move(value)).first->second.get();
  }
  QRhiGraphicsPipeline *shadowPipeline(const Draw &draw) {
    const int key =
        (draw.material.flags[2] > .5F ? 1 : 0) | (draw.mirrored ? 2 : 0);
    if (shadowPipelines.contains(key)) {
      return shadowPipelines.at(key).get();
    }
    auto value =
        std::unique_ptr<QRhiGraphicsPipeline>(rhi->newGraphicsPipeline());
    value->setDepthTest(true);
    value->setDepthWrite(true);
    value->setDepthOp(QRhiGraphicsPipeline::LessOrEqual);
    value->setCullMode((key & 1) ? QRhiGraphicsPipeline::None
                                 : QRhiGraphicsPipeline::Front);
    value->setFrontFace(draw.mirrored ? QRhiGraphicsPipeline::CW
                                      : QRhiGraphicsPipeline::CCW);
    value->setShaderStages({{QRhiShaderStage::Vertex,
                             shader(":/game/shaders/pbr_shadow.vert.qsb")},
                            {QRhiShaderStage::Fragment,
                             shader(":/game/shaders/pbr_shadow.frag.qsb")}});
    QRhiVertexInputLayout layout;
    layout.setBindings({{sizeof(Vertex3D)}});
    layout.setAttributes(
        {{0, 0, QRhiVertexInputAttribute::Float3, 0},
         {0, 2, QRhiVertexInputAttribute::Float2, 6 * sizeof(float)},
         {0, 3, QRhiVertexInputAttribute::Float4, 8 * sizeof(float)}});
    value->setVertexInputLayout(layout);
    value->setShaderResourceBindings(shadowBinding(draw));
    value->setRenderPassDescriptor(shadowPass.get());
    if (!value->create()) {
      throw Error("render", "Scene shadow pipeline creation failed");
    }
    return shadowPipelines.emplace(key, std::move(value)).first->second.get();
  }
  struct ShadowStats {
    std::size_t drawCalls = 0, triangles = 0;
  };
  ShadowStats renderShadows(QRhiCommandBuffer *cb,
                            QRhiResourceUpdateBatch *&updates) {
    ShadowStats result;
    if (shadowMatrices.empty()) {
      return result;
    }
    for (auto *targets : {&directionalTargets, &pointTargets}) {
      for (auto &target : *targets) {
        cb->beginPass(target.target.get(), Qt::black, {1, 0}, updates);
        updates = nullptr;
        const auto dimensions = target.target->pixelSize();
        for (const auto &draw : draws) {
          if (!draw.cast || draw.decal) {
            continue;
          }
          cb->setGraphicsPipeline(shadowPipeline(draw));
          cb->setViewport(
              {0, 0, float(dimensions.width()), float(dimensions.height())});
          const QRhiCommandBuffer::DynamicOffset offsets[] = {
              {1, quint32(draw.uniform * materialStride)},
              {8, quint32(target.uniform * passStride)}};
          cb->setShaderResources(shadowBinding(draw), 2, offsets);
          const QRhiCommandBuffer::VertexInput input(draw.mesh->vertices.get(),
                                                     0);
          cb->setVertexInput(0, 1, &input, draw.mesh->indices.get(), 0,
                             QRhiCommandBuffer::IndexUInt32);
          if (draw.mesh->indexCount) {
            cb->drawIndexed(draw.mesh->indexCount);
          } else {
            cb->draw(draw.mesh->vertexCount);
          }
          ++result.drawCalls;
          result.triangles += (draw.mesh->indexCount ? draw.mesh->indexCount
                                                     : draw.mesh->vertexCount) /
                              3;
        }
        cb->endPass();
      }
    }
    return result;
  }

  QRhiSampler *sampler(const ModelSampler &source) {
    auto key = samplerKey(source);
    auto found = samplers.find(key);
    if (found != samplers.end()) {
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
        address(source.wrapS), address(source.wrapT)));
    if (!value->create()) {
      throw Error("render", "Scene material sampler creation failed");
    }
    auto *result = value.get();
    samplers.emplace(key, std::move(value));
    return result;
  }
  void texture(const std::string &id, const QImage &source, bool srgb,
               QRhiResourceUpdateBatch *update) {
    if (textures.contains(id)) {
      return;
    }
    const auto pixels =
        std::size_t(source.width()) * std::size_t(source.height());
    if (source.isNull() || textures.size() >= 512 ||
        texturePixels + pixels > TexturePixelBudget) {
      throw Error("resource_limit", "Scene texture cache budget exceeded");
    }
    // QRhi GLES 6.12 does not implement the sRGB flag for RGBA8. Decode
    // before filtering so every backend interpolates and builds mips in linear
    // space. Half floats preserve the authored dark values without 8-bit loss.
    const auto image = source.convertToFormat(QImage::Format_RGBA8888);
    std::size_t bytes = 0;
    for (int width = image.width(), height = image.height();;
         width = std::max(1, width / 2), height = std::max(1, height / 2)) {
      bytes += std::size_t(width) * height * (srgb ? 8 : 4);
      if (width == 1 && height == 1) {
        break;
      }
    }
    if (bytes > TextureByteBudget - textureBytes) {
      throw Error("resource_limit", "Scene GPU image byte budget exceeded");
    }
    Texture target;
    const auto flags =
        QRhiTexture::MipMapped | QRhiTexture::UsedWithGenerateMips;
    target.value.reset(
        rhi->newTexture(srgb ? QRhiTexture::RGBA16F : QRhiTexture::RGBA8,
                        source.size(), 1, flags));
    if (!target.value->create()) {
      throw Error("render", "Scene material texture allocation failed");
    }
    if (srgb) {
      QByteArray decoded(qsizetype(pixels * 8), 0);
      std::array<qfloat16, 256> lookup;
      for (int i = 0; i < 256; ++i) {
        lookup[i] = qfloat16(linear(float(i) / 255));
      }
      for (int y = 0; y < image.height(); ++y) {
        const auto *row = image.constScanLine(y);
        for (int x = 0; x < image.width(); ++x) {
          const std::array<qfloat16, 4> pixel = {
              lookup[row[x * 4]], lookup[row[x * 4 + 1]],
              lookup[row[x * 4 + 2]], qfloat16(float(row[x * 4 + 3]) / 255)};
          std::memcpy(decoded.data() + (std::size_t(y) * image.width() + x) * 8,
                      pixel.data(), 8);
        }
      }
      update->uploadTexture(
          target.value.get(),
          QRhiTextureUploadDescription({QRhiTextureUploadEntry(
              0, 0, QRhiTextureSubresourceUploadDescription(decoded))}));
    } else {
      update->uploadTexture(target.value.get(), image);
    }
    update->generateMips(target.value.get());
    textureBytes += bytes;
    texturePixels += pixels;
    textures.emplace(id, std::move(target));
  }
  void clearDynamicMeshes() {
    for (auto entry = meshes.begin(); entry != meshes.end();) {
      if (entry->second.dynamic) {
        meshBytes -= entry->second.bytes;
        dynamicMeshBytes -= entry->second.bytes;
        --dynamicMeshCount;
        entry = meshes.erase(entry);
      } else {
        ++entry;
      }
    }
  }
  bool evictOldestUnusedDynamicMesh() {
    auto victim = meshes.end();
    for (auto it = meshes.begin(); it != meshes.end(); ++it) {
      if (!it->second.dynamic || it->second.lastUsedFrame >= frameIndex) {
        continue;
      }
      if (victim == meshes.end() ||
          it->second.lastUsedOrder < victim->second.lastUsedOrder) {
        victim = it;
      }
    }
    if (victim == meshes.end()) {
      return false;
    }
    meshBytes -= victim->second.bytes;
    dynamicMeshBytes -= victim->second.bytes;
    --dynamicMeshCount;
    meshes.erase(victim);
    return true;
  }
  void trimDynamicMeshes() {
    while (dynamicMeshCount > MaxDynamicMeshEntries ||
           dynamicMeshBytes > DynamicMeshByteBudget) {
      if (!evictOldestUnusedDynamicMesh()) {
        break;
      }
    }
  }
  Mesh &mesh(const std::string &id, const std::vector<Vertex3D> &vertices,
             const std::vector<std::uint32_t> &indices,
             QRhiResourceUpdateBatch *update) {
    auto found = meshes.find(id);
    if (found != meshes.end()) {
      return found->second;
    }
    const std::size_t bytes = vertices.size() * sizeof(Vertex3D) +
                              indices.size() * sizeof(std::uint32_t);
    if (vertices.empty() || bytes > MeshByteBudget) {
      throw Error("resource_limit", "Scene GPU mesh cache budget exceeded");
    }
    while (bytes > MeshByteBudget - meshBytes) {
      if (!evictOldestUnusedDynamicMesh()) {
        break;
      }
    }
    if (bytes > MeshByteBudget - meshBytes) {
      throw Error("resource_limit", "Scene GPU mesh cache budget exceeded");
    }
    Mesh result;
    result.vertexCount = int(vertices.size());
    result.indexCount = int(indices.size());
    result.vertices.reset(
        rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer,
                       int(vertices.size() * sizeof(Vertex3D))));
    if (!result.vertices->create()) {
      throw Error("render", "Scene vertex buffer allocation failed");
    }
    update->uploadStaticBuffer(result.vertices.get(), vertices.data());
    if (!indices.empty()) {
      result.indices.reset(
          rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::IndexBuffer,
                         int(indices.size() * sizeof(std::uint32_t))));
      if (!result.indices->create()) {
        throw Error("render", "Scene index buffer allocation failed");
      }
      update->uploadStaticBuffer(result.indices.get(), indices.data());
    }
    QVector3D minimum(vertices.front().x, vertices.front().y,
                      vertices.front().z),
        maximum = minimum;
    for (const auto &v : vertices) {
      minimum.setX(std::min(minimum.x(), v.x));
      minimum.setY(std::min(minimum.y(), v.y));
      minimum.setZ(std::min(minimum.z(), v.z));
      maximum.setX(std::max(maximum.x(), v.x));
      maximum.setY(std::max(maximum.y(), v.y));
      maximum.setZ(std::max(maximum.z(), v.z));
    }
    result.center = (minimum + maximum) / 2;
    result.bytes = bytes;
    meshBytes += bytes;
    return meshes.emplace(id, std::move(result)).first->second;
  }
  Mesh &dynamicMesh(const std::string &key,
                    const std::vector<Vertex3D> &vertices,
                    const std::vector<std::uint32_t> &indices,
                    QRhiResourceUpdateBatch *updates) {
    const auto bytes = vertices.size() * sizeof(Vertex3D) +
                       indices.size() * sizeof(std::uint32_t);
    auto found = meshes.find(key);
    if (found != meshes.end() &&
        (found->second.vertexCount != int(vertices.size()) ||
         found->second.indexCount != int(indices.size()))) {
      meshBytes -= found->second.bytes;
      if (found->second.dynamic) {
        dynamicMeshBytes -= found->second.bytes;
        --dynamicMeshCount;
      }
      meshes.erase(found);
      found = meshes.end();
    }
    if (found == meshes.end()) {
      if (vertices.empty() || bytes > MeshByteBudget) {
        throw Error("resource_limit", "Scene dynamic mesh budget exceeded");
      }
      while (bytes > MeshByteBudget - meshBytes ||
             dynamicMeshCount >= MaxDynamicMeshEntries ||
             bytes > DynamicMeshByteBudget ||
             dynamicMeshBytes > DynamicMeshByteBudget - bytes) {
        if (!evictOldestUnusedDynamicMesh()) {
          break;
        }
      }
      if (bytes > MeshByteBudget - meshBytes) {
        throw Error("resource_limit", "Scene dynamic mesh budget exceeded");
      }
      Mesh result;
      result.vertexCount = int(vertices.size());
      result.indexCount = int(indices.size());
      result.bytes = bytes;
      result.dynamic = true;
      result.vertices.reset(
          rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::VertexBuffer,
                         int(vertices.size() * sizeof(Vertex3D))));
      if (!result.vertices->create()) {
        throw Error("render", "Scene dynamic vertex allocation failed");
      }
      if (!indices.empty()) {
        result.indices.reset(
            rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::IndexBuffer,
                           int(indices.size() * sizeof(std::uint32_t))));
        if (!result.indices->create()) {
          throw Error("render", "Scene dynamic index allocation failed");
        }
        updates->uploadStaticBuffer(result.indices.get(), indices.data());
      }
      meshBytes += bytes;
      dynamicMeshBytes += bytes;
      ++dynamicMeshCount;
      ++dynamicMeshAllocations;
      found = meshes.emplace(key, std::move(result)).first;
    }
    found->second.lastUsedFrame = frameIndex;
    found->second.lastUsedOrder = ++dynamicAccessOrder;
    updates->updateDynamicBuffer(found->second.vertices.get(), 0,
                                 int(vertices.size() * sizeof(Vertex3D)),
                                 vertices.data());
    QVector3D minimum(vertices.front().x, vertices.front().y,
                      vertices.front().z),
        maximum = minimum;
    for (const auto &v : vertices) {
      for (int i = 0; i < 3; ++i) {
        const float coordinate = i == 0 ? v.x : i == 1 ? v.y : v.z;
        minimum[i] = std::min(minimum[i], coordinate);
        maximum[i] = std::max(maximum[i], coordinate);
      }
    }
    found->second.center = (minimum + maximum) / 2;
    return found->second;
  }
  void initialize(QRhi *device, QRhiRenderTarget *output) {
    rhi = device;
    materialStride = rhi->ubufAligned(sizeof(MaterialUniform));
    passStride = rhi->ubufAligned(64);
    sceneBuffer.reset(rhi->newBuffer(
        QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(SceneUniform)));
    materialBuffer.reset(rhi->newBuffer(QRhiBuffer::Dynamic,
                                        QRhiBuffer::UniformBuffer,
                                        MaxDraws * materialStride));
    passBuffer.reset(rhi->newBuffer(QRhiBuffer::Dynamic,
                                    QRhiBuffer::UniformBuffer,
                                    MaxShadows * passStride));
    copyBuffer.reset(rhi->newBuffer(
        QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(CopyUniform)));
    if (!sceneBuffer->create() || !materialBuffer->create() ||
        !passBuffer->create() || !copyBuffer->create()) {
      throw Error("render", "Scene uniform buffer allocation failed");
    }
    clampSampler.reset(rhi->newSampler(
        QRhiSampler::Linear, QRhiSampler::Linear, QRhiSampler::None,
        QRhiSampler::ClampToEdge, QRhiSampler::ClampToEdge));
    shadowSampler.reset(rhi->newSampler(
        QRhiSampler::Linear, QRhiSampler::Linear, QRhiSampler::None,
        QRhiSampler::ClampToEdge, QRhiSampler::ClampToEdge));
    shadowSampler->setTextureCompareOp(QRhiSampler::LessOrEqual);
    if (!clampSampler->create() || !shadowSampler->create()) {
      throw Error("render", "Scene shared sampler creation failed");
    }
    directionalDepth.reset(rhi->newTextureArray(QRhiTexture::D32F, 1, {1, 1}, 1,
                                                QRhiTexture::RenderTarget));
    pointDepth.reset(rhi->newTextureArray(QRhiTexture::D32F, 1, {1, 1}, 1,
                                          QRhiTexture::RenderTarget));
    dfg.reset(rhi->newTexture(QRhiTexture::RGBA16F, {16, 16}));
    if (!directionalDepth->create() || !pointDepth->create() ||
        !dfg->create()) {
      throw Error("render", "Scene lighting target allocation failed");
    }
    outputSamples = output->sampleCount();
  }
  void resize(QSize dimensions) {
    if (size == dimensions) {
      return;
    }
    pipelines.clear();
    bindings.clear();
    copyPipeline.reset();
    hudPipeline.reset();
    copyBindings.reset();
    hudBindings.reset();
    hdrTarget.reset();
    transparentTarget.reset();
    hdrPass.reset();
    transparentPass.reset();
    hdr.reset(rhi->newTexture(QRhiTexture::RGBA16F, dimensions, 1,
                              QRhiTexture::RenderTarget));
    linearDepth.reset(rhi->newTexture(QRhiTexture::R32F, dimensions, 1,
                                      QRhiTexture::RenderTarget));
    depth.reset(rhi->newTexture(QRhiTexture::D32F, dimensions, 1,
                                QRhiTexture::RenderTarget));
    hud.reset(rhi->newTexture(QRhiTexture::RGBA8, dimensions));
    if (!hdr->create() || !linearDepth->create() || !depth->create() ||
        !hud->create()) {
      throw Error("render", "Scene HDR target allocation failed");
    }
    QRhiTextureRenderTargetDescription opaque;
    opaque.setColorAttachments({QRhiColorAttachment(hdr.get()),
                                QRhiColorAttachment(linearDepth.get())});
    opaque.setDepthTexture(depth.get());
    hdrTarget.reset(rhi->newTextureRenderTarget(opaque));
    hdrPass.reset(hdrTarget->newCompatibleRenderPassDescriptor());
    hdrTarget->setRenderPassDescriptor(hdrPass.get());
    QRhiTextureRenderTargetDescription transparent(
        QRhiColorAttachment(hdr.get()));
    transparent.setDepthTexture(depth.get());
    transparentTarget.reset(rhi->newTextureRenderTarget(
        transparent,
        QRhiTextureRenderTarget::PreserveColorContents |
            QRhiTextureRenderTarget::PreserveDepthStencilContents));
    transparentPass.reset(
        transparentTarget->newCompatibleRenderPassDescriptor());
    transparentTarget->setRenderPassDescriptor(transparentPass.get());
    if (!hdrTarget->create() || !transparentTarget->create()) {
      throw Error("render", "Scene HDR framebuffer allocation failed");
    }
    size = dimensions;
  }
  QRhiShaderResourceBindings *binding(const Draw &draw) {
    const auto &b = draw.baseSampler, &n = draw.normalSampler,
               &mr = draw.metallicRoughnessSampler;
    const std::string key =
        draw.base + '|' + draw.normal + '|' + std::to_string(b.wrapS) + ':' +
        std::to_string(b.wrapT) + ':' + std::to_string(b.magFilter) + ':' +
        std::to_string(b.minFilter) + '|' + std::to_string(n.wrapS) + ':' +
        std::to_string(n.wrapT) + ':' + std::to_string(n.magFilter) + ':' +
        std::to_string(n.minFilter) + '|' + draw.metallicRoughness + '|' +
        std::to_string(mr.wrapS) + ':' + std::to_string(mr.wrapT) + ':' +
        std::to_string(mr.magFilter) + ':' + std::to_string(mr.minFilter);
    auto found = bindings.find(key);
    if (found != bindings.end()) {
      return found->second.get();
    }
    auto value = std::unique_ptr<QRhiShaderResourceBindings>(
        rhi->newShaderResourceBindings());
    value->setBindings(
        {QRhiShaderResourceBinding::uniformBuffer(
             0,
             QRhiShaderResourceBinding::VertexStage |
                 QRhiShaderResourceBinding::FragmentStage,
             sceneBuffer.get()),
         QRhiShaderResourceBinding::uniformBufferWithDynamicOffset(
             1,
             QRhiShaderResourceBinding::VertexStage |
                 QRhiShaderResourceBinding::FragmentStage,
             materialBuffer.get(), sizeof(MaterialUniform)),
         QRhiShaderResourceBinding::sampledTexture(
             2, QRhiShaderResourceBinding::FragmentStage,
             textures.at(draw.base).value.get(), sampler(draw.baseSampler)),
         QRhiShaderResourceBinding::sampledTexture(
             3, QRhiShaderResourceBinding::FragmentStage,
             textures.at(draw.normal).value.get(), sampler(draw.normalSampler)),
         QRhiShaderResourceBinding::sampledTexture(
             4, QRhiShaderResourceBinding::FragmentStage,
             directionalDepth.get(), shadowSampler.get()),
         QRhiShaderResourceBinding::sampledTexture(
             5, QRhiShaderResourceBinding::FragmentStage, pointDepth.get(),
             shadowSampler.get()),
         QRhiShaderResourceBinding::sampledTexture(
             6, QRhiShaderResourceBinding::FragmentStage,
             (sky.environmentTexture() ? sky.environmentTexture()
                                       : textures.at("white").value.get()),
             sky.sampler()),
         QRhiShaderResourceBinding::sampledTexture(
             7, QRhiShaderResourceBinding::FragmentStage,
             (sky.environmentTexture() ? sky.environmentTexture()
                                       : textures.at("white").value.get()),
             sky.sampler()),
         QRhiShaderResourceBinding::sampledTexture(
             8, QRhiShaderResourceBinding::FragmentStage,
             textures.at(draw.metallicRoughness).value.get(),
             sampler(draw.metallicRoughnessSampler)),
         QRhiShaderResourceBinding::sampledTexture(
             9, QRhiShaderResourceBinding::FragmentStage, dfg.get(),
             clampSampler.get())});
    if (!value->create()) {
      throw Error("render", "Scene material bindings creation failed");
    }
    auto *result = value.get();
    bindings.emplace(key, std::move(value));
    return result;
  }
  QRhiGraphicsPipeline *pipeline(const Draw &draw, bool transparent) {
    int key = (transparent ? 1 : 0) | (draw.material.flags[2] > .5F ? 2 : 0) |
              (draw.decal ? 4 : 0) | (draw.depthWrite ? 8 : 0) |
              (draw.additive ? 16 : 0) | (draw.mirrored ? 32 : 0);
    auto found = pipelines.find(key);
    if (found != pipelines.end()) {
      return found->second.get();
    }
    auto value =
        std::unique_ptr<QRhiGraphicsPipeline>(rhi->newGraphicsPipeline());
    value->setTopology(QRhiGraphicsPipeline::Triangles);
    value->setFrontFace(draw.mirrored ? QRhiGraphicsPipeline::CW
                                      : QRhiGraphicsPipeline::CCW);
    value->setDepthTest(true);
    value->setDepthWrite(draw.depthWrite && !draw.decal);
    value->setDepthOp(QRhiGraphicsPipeline::LessOrEqual);
    value->setCullMode(draw.material.flags[2] > .5F
                           ? QRhiGraphicsPipeline::None
                           : QRhiGraphicsPipeline::Back);
    if (draw.decal) {
      value->setDepthBias(-2);
      value->setSlopeScaledDepthBias(-2);
    }
    value->setShaderStages(
        {{QRhiShaderStage::Vertex, shader(":/game/shaders/pbr.vert.qsb")},
         {QRhiShaderStage::Fragment,
          shader(transparent ? ":/game/shaders/pbr_transparent.frag.qsb"
                             : ":/game/shaders/pbr.frag.qsb")}});
    QRhiVertexInputLayout layout;
    layout.setBindings({{sizeof(Vertex3D)}});
    layout.setAttributes(
        {{0, 0, QRhiVertexInputAttribute::Float3, 0},
         {0, 1, QRhiVertexInputAttribute::Float3, 3 * sizeof(float)},
         {0, 2, QRhiVertexInputAttribute::Float2, 6 * sizeof(float)},
         {0, 3, QRhiVertexInputAttribute::Float4, 8 * sizeof(float)}});
    value->setVertexInputLayout(layout);
    value->setShaderResourceBindings(binding(draw));
    value->setRenderPassDescriptor(transparent ? transparentPass.get()
                                               : hdrPass.get());
    QRhiGraphicsPipeline::TargetBlend colorBlend;
    colorBlend.enable = transparent || draw.decal;
    colorBlend.srcColor = QRhiGraphicsPipeline::SrcAlpha;
    colorBlend.dstColor = draw.additive
                              ? QRhiGraphicsPipeline::One
                              : QRhiGraphicsPipeline::OneMinusSrcAlpha;
    colorBlend.srcAlpha = QRhiGraphicsPipeline::One;
    colorBlend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
    if (transparent) {
      value->setTargetBlends({colorBlend});
    } else {
      QRhiGraphicsPipeline::TargetBlend depthBlend;
      depthBlend.colorWrite = draw.decal ? QRhiGraphicsPipeline::ColorMask{}
                                         : QRhiGraphicsPipeline::R;
      value->setTargetBlends({colorBlend, depthBlend});
    }
    if (!value->create()) {
      throw Error("render", "Scene PBR pipeline creation failed");
    }
    auto *result = value.get();
    pipelines.emplace(key, std::move(value));
    return result;
  }
  void draw(QRhiCommandBuffer *cb, Draw &value, bool transparent) {
    cb->setGraphicsPipeline(pipeline(value, transparent));
    cb->setViewport({0, 0, float(size.width()), float(size.height())});
    const QRhiCommandBuffer::DynamicOffset offset{
        1, quint32(value.uniform * materialStride)};
    cb->setShaderResources(binding(value), 1, &offset);
    const QRhiCommandBuffer::VertexInput input(value.mesh->vertices.get(), 0);
    cb->setVertexInput(0, 1, &input, value.mesh->indices.get(), 0,
                       QRhiCommandBuffer::IndexUInt32);
    if (value.mesh->indexCount) {
      cb->drawIndexed(value.mesh->indexCount);
    } else {
      cb->draw(value.mesh->vertexCount);
    }
  }
  void copy(QRhiCommandBuffer *cb, QRhiRenderTarget *output,
            QRhiTexture *source) {
    // Bindings change when the post-processing target chain changes.
    if (copiedTexture != source || !copyBindings || !hudBindings) {
      copyPipeline.reset();
      hudPipeline.reset();
      copyBindings.reset(rhi->newShaderResourceBindings());
      copyBindings->setBindings(
          {QRhiShaderResourceBinding::uniformBuffer(
               0,
               QRhiShaderResourceBinding::VertexStage |
                   QRhiShaderResourceBinding::FragmentStage,
               copyBuffer.get()),
           QRhiShaderResourceBinding::sampledTexture(
               1, QRhiShaderResourceBinding::FragmentStage, source,
               clampSampler.get())});
      hudBindings.reset(rhi->newShaderResourceBindings());
      hudBindings->setBindings(
          {QRhiShaderResourceBinding::uniformBuffer(
               0,
               QRhiShaderResourceBinding::VertexStage |
                   QRhiShaderResourceBinding::FragmentStage,
               copyBuffer.get()),
           QRhiShaderResourceBinding::sampledTexture(
               1, QRhiShaderResourceBinding::FragmentStage, hud.get(),
               clampSampler.get())});
      if (!copyBindings->create() || !hudBindings->create()) {
        throw Error("render", "Scene final bindings creation failed");
      }
      copiedTexture = source;
    }
    const auto create = [&](std::unique_ptr<QRhiGraphicsPipeline> &p,
                            QRhiShaderResourceBindings *bindings, bool blend) {
      if (p) {
        return;
      }
      p.reset(rhi->newGraphicsPipeline());
      p->setTopology(QRhiGraphicsPipeline::Triangles);
      p->setSampleCount(output->sampleCount());
      p->setShaderStages(
          {{QRhiShaderStage::Vertex,
            shader(":/game/shaders/scene_copy.vert.qsb")},
           {QRhiShaderStage::Fragment,
            shader(blend ? ":/game/shaders/scene_hud.frag.qsb"
                         : ":/game/shaders/scene_copy.frag.qsb")}});
      p->setShaderResourceBindings(bindings);
      p->setRenderPassDescriptor(output->renderPassDescriptor());
      QRhiGraphicsPipeline::TargetBlend b;
      b.enable = blend;
      b.srcColor = QRhiGraphicsPipeline::One;
      b.dstColor = QRhiGraphicsPipeline::OneMinusSrcAlpha;
      b.srcAlpha = QRhiGraphicsPipeline::One;
      b.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
      p->setTargetBlends({b});
      if (!p->create()) {
        throw Error("render", "Scene final pipeline creation failed");
      }
    };
    create(copyPipeline, copyBindings.get(), false);
    create(hudPipeline, hudBindings.get(), true);
    cb->beginPass(output, Qt::black, {1, 0});
    cb->setGraphicsPipeline(copyPipeline.get());
    cb->setViewport({0, 0, float(size.width()), float(size.height())});
    cb->setShaderResources(copyBindings.get());
    cb->draw(3);
    cb->setGraphicsPipeline(hudPipeline.get());
    cb->setViewport({0, 0, float(size.width()), float(size.height())});
    cb->setShaderResources(hudBindings.get());
    cb->draw(3);
    cb->endPass();
  }
};
Scene3D::Scene3D() : state_(std::make_unique<State>()) {}
Scene3D::~Scene3D() = default;
RenderReport
Scene3D::renderTyped(QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *output,
                     const schema::NativeGame3dDocument &document,
                     const schema::NativeFrame3D &frame,
                     const std::shared_ptr<const SceneModels3D> &models,
                     const std::shared_ptr<const RenderImages> &images,
                     const std::shared_ptr<const RenderFonts> &fonts) {
  if (state_->rhi != rhi || state_->outputSamples != output->sampleCount()) {
    state_ = std::make_unique<State>();
    state_->initialize(rhi, output);
  }
  auto &s = *state_;
  s.resize(output->pixelSize());
  if (s.models != models || s.images != images) {
    s.bindings.clear();
    s.pipelines.clear();
    s.meshes.clear();
    s.textures.clear();
    s.imageKeys.clear();
    s.meshBytes = 0;
    s.dynamicMeshBytes = 0;
    s.dynamicMeshCount = 0;
    s.dynamicCacheScope.reset();
    s.texturePixels = 0;
    s.textureBytes = 0;
    s.defaultsUploaded = false;
    s.models = models;
    s.images = images;
    s.decals.clear();
  }
  const std::string activeSceneId =
      frame.sceneId.empty() ? document.initialSceneId : frame.sceneId;
  const State::DynamicCacheScope dynamicScope{document.id, document.revision,
                                              activeSceneId, frame.generation};
  if (!s.dynamicCacheScope.has_value() || *s.dynamicCacheScope != dynamicScope) {
    s.clearDynamicMeshes();
    s.dynamicCacheScope = dynamicScope;
  }
  ++s.frameIndex;
  auto *update = rhi->nextResourceUpdateBatch();
  QImage white(1, 1, QImage::Format_RGBA8888);
  white.fill(Qt::white);
  s.texture("white", white, false, update);
  QImage normal(1, 1, QImage::Format_RGBA8888);
  normal.fill(QColor(128, 128, 255));
  s.texture("normal", normal, false, update);
  if (!s.defaultsUploaded) {
    QFile lut(":/game/native-dfg.rg16f");
    if (!lut.open(QIODevice::ReadOnly) || lut.size() != 1024) {
      throw Error("render", "DFG material integration lookup is unavailable");
    }
    const auto rg = lut.readAll();
    QFile provenance(":/game/native-dfg.json");
    if (!provenance.open(QIODevice::ReadOnly)) {
      throw Error("render",
                  "DFG material integration provenance is unavailable");
    }
    const auto provenanceDoc = QJsonDocument::fromJson(provenance.readAll());
    const auto expectedSha =
        provenanceDoc.object().value(QStringLiteral("sha256")).toString().toStdString();
    const std::vector<std::uint8_t> lutBytes(rg.begin(), rg.end());
    if (expectedSha.empty() || expectedSha != assetDigest(lutBytes)) {
      throw Error("render", "DFG material integration digest mismatch");
    }
    QByteArray rgba(2048, 0);
    for (int pixel = 0; pixel < 256; ++pixel) {
      std::memcpy(rgba.data() + pixel * 8, rg.constData() + pixel * 4, 4);
      rgba[pixel * 8 + 7] = char(0x3c);
    }
    update->uploadTexture(
        s.dfg.get(),
        QRhiTextureUploadDescription({QRhiTextureUploadEntry(
            0, 0, QRhiTextureSubresourceUploadDescription(rgba))}));
    s.defaultsUploaded = true;
  }
  if (!frame.environment.has_value()) {
    throw Error("render", "Scene3D requires frame environment");
  }
  const auto &env = *frame.environment;
  const auto camera = resolveCamera3D(document, frame);
  const auto eye = vector(camera.position);
  const auto destination = vector(camera.target);
  const auto up =
      camera.up.has_value() ? vector(*camera.up) : QVector3D(0, 1, 0);
  QMatrix4x4 view, projection;
  view.lookAt(eye, destination, up);
  const float near = static_cast<float>(camera.near.value_or(.05));
  const float far = static_cast<float>(camera.far.value_or(10000.0));
  projection.perspective(static_cast<float>(camera.fov),
                         float(s.size.width()) / std::max(1, s.size.height()),
                         near, far);
  SceneUniform scene;
  scene.viewProjection = rhi->clipSpaceCorrMatrix() * projection * view;
  scene.view = view;
  scene.inverseViewProjection = scene.viewProjection.inverted();
  scene.cameraNear = {eye.x(), eye.y(), eye.z(), near};
  scene.targetFar = {destination.x(), destination.y(), destination.z(), far};
  auto ambient = color(env.ambient.color);
  const float ambientIntensity = static_cast<float>(env.ambient.intensity);
  scene.ambientCount = {ambient[0] * ambientIntensity,
                        ambient[1] * ambientIntensity,
                        ambient[2] * ambientIntensity, 0};
  scene.backend = {rhi->isClipDepthZeroToOne() ? 1.F : 0.F,
                   rhi->isYUpInFramebuffer() ? 1.F : -1.F,
                   float(s.size.width()), float(s.size.height())};
  if (env.fog.has_value()) {
    const auto &fog = *env.fog;
    scene.fogColorEnabled = color(fog.color, 1);
    scene.fogSettings = {
        static_cast<float>(fog.density),
        static_cast<float>(fog.baseHeight),
        fog.omittedFields_.test(4) ? 1.F : static_cast<float>(fog.heightFalloff),
        static_cast<float>(fog.maxOpacity)};
  }
  DecalTransforms3D world;
  std::map<std::string, const schema::NativeFrameEntity3D *> entities;
  std::set<std::string> resolved;
  for (const auto &entity : frame.entities) {
    entities.emplace(entity.id, &entity);
    const auto committed = frame.worldTransforms.find(entity.id);
    if (committed != frame.worldTransforms.end()) {
      world.emplace(entity.id, matrix(committed->second));
      resolved.insert(entity.id);
    } else {
      world.emplace(entity.id, matrix(entity.transform));
    }
  }
  // Committed world poses are authoritative. Authored editor previews may
  // still contain local parents; resolve each ancestor once, without recursion.
  for (const auto &entity : frame.entities) {
    auto id = entity.id;
    if (resolved.contains(id)) {
      continue;
    }
    std::vector<std::string> chain;
    const schema::NativeFrameEntity3D *cursor = &entity;
    while (!resolved.contains(id)) {
      if (!cursor->parentId.has_value()) {
        resolved.insert(id);
        break;
      }
      if (chain.size() >= entities.size()) {
        throw Error("render", "Scene visual parent cycle");
      }
      chain.push_back(id);
      id = *cursor->parentId;
      const auto found = entities.find(id);
      if (found == entities.end()) {
        throw Error("render", "Scene visual parent unavailable");
      }
      cursor = found->second;
    }
    auto composed = world.at(id);
    for (auto ancestor = chain.rbegin(); ancestor != chain.rend(); ++ancestor) {
      composed *= matrix(entities.at(*ancestor)->transform);
      world.at(*ancestor) = composed;
      resolved.insert(*ancestor);
    }
  }
  std::vector<std::pair<std::uint64_t, const schema::NativeFrameEntity3D *>>
      order;
  order.reserve(entities.size());
  for (const auto &entity : frame.entities) {
    const auto it = frame.authoredOrder.find(entity.id);
    const std::uint64_t rank = (it != frame.authoredOrder.end() && it->second >= 0)
                                   ? static_cast<std::uint64_t>(it->second)
                                   : std::uint64_t(-1);
    order.emplace_back(rank, &entity);
  }
  std::stable_sort(
      order.begin(), order.end(),
      [](const auto &a, const auto &b) { return a.first < b.first; });
  std::vector<const schema::NativeFrameEntity3D *> orderedEntities;
  orderedEntities.reserve(order.size());
  for (const auto &entry : order) {
    orderedEntities.push_back(entry.second);
  }
  // Match gameSkySunDirection3D: first matching directional light, then
  // the fixed default when no directional source is available.
  QVector3D sunDirection(0, .5F, -1);
  const schema::NativeGameEnvironment3DSkyProcedural *proceduralSky = nullptr;
  if (env.sky.has_value()) {
    proceduralSky =
        std::get_if<schema::NativeGameEnvironment3DSkyProcedural>(&*env.sky);
  }
  for (const auto *entry : orderedEntities) {
    if (!entry->light3d.has_value() ||
        !std::holds_alternative<schema::NativeGameLight3DDirectional>(
            *entry->light3d)) {
      continue;
    }
    if (proceduralSky && proceduralSky->sunEntityId.has_value() &&
        *proceduralSky->sunEntityId != entry->id) {
      continue;
    }
    sunDirection = world.at(entry->id).mapVector({0, 0, 1}).normalized();
    break;
  }
  s.sky.prepareTyped(rhi, cb, env, sunDirection);
  if (proceduralSky != nullptr) {
    const auto normSun = sunDirection.normalized();
    State::SkyCacheKey key{static_cast<float>(proceduralSky->turbidity),
                           static_cast<float>(proceduralSky->rayleigh),
                           proceduralSky->groundColor,
                           normSun.x(),
                           normSun.y(),
                           normSun.z()};
    if (!s.lastSkyKey.has_value() || *s.lastSkyKey != key) {
      ++s.skyBuilds;
      s.lastSkyKey = std::move(key);
    }
  }
  if (s.skyTexture != s.sky.environmentTexture()) {
    s.pipelines.clear();
    s.bindings.clear();
    s.skyTexture = s.sky.environmentTexture();
  }
  scene.environment = {s.skyTexture ? 1.F : 0.F, s.sky.intensity(), 8, 0};
  SkyCamera3D skyCamera;
  skyCamera.inverseViewProjection = scene.inverseViewProjection.matrix();
  skyCamera.cameraPosition = eye;
  skyCamera.pixelSize = s.size;
  skyCamera.far = far;
  s.sky.prepareBackground(update, s.hdrPass.get(), skyCamera);
  s.draws.clear();
  const auto append = [&](State::Mesh &mesh, MaterialUniform m,
                          const ModelMaterial &source, const std::string &asset,
                          bool cast, bool decal = false) {
    if (s.draws.size() >= MaxDraws) {
      throw Error("resource_limit", "Scene draw budget exceeded");
    }
    State::Draw draw;
    draw.mesh = &mesh;
    draw.material = std::move(m);
    draw.cast = cast;
    draw.decal = decal;
    draw.depthWrite = source.alphaMode != "BLEND" && !decal;
    draw.mirrored = draw.material.model.matrix().determinant() < 0;
    draw.base = "white";
    draw.normal = "normal";
    draw.metallicRoughness = "white";
    draw.baseSampler = source.baseColorSampler;
    draw.normalSampler = source.normalSampler;
    draw.metallicRoughnessSampler = source.metallicRoughnessSampler;
    if (source.image >= 0) {
      const auto &image = models->at(asset)->images.at(source.image);
      if (!s.imageKeys.contains(&image)) {
        s.imageKeys[&image] = assetDigest(image.bytes);
      }
      draw.base = s.imageKeys.at(&image) + ":srgb";
      if (!s.textures.contains(draw.base)) {
        s.texture(draw.base, decode(models->at(asset)->images.at(source.image)),
                  true, update);
      }
    }
    if (source.normalImage >= 0) {
      const auto &image = models->at(asset)->images.at(source.normalImage);
      if (!s.imageKeys.contains(&image)) {
        s.imageKeys[&image] = assetDigest(image.bytes);
      }
      draw.normal = s.imageKeys.at(&image) + ":linear";
      if (!s.textures.contains(draw.normal)) {
        s.texture(draw.normal,
                  decode(models->at(asset)->images.at(source.normalImage)),
                  false, update);
      }
    }
    if (source.metallicRoughnessImage >= 0) {
      const auto &image =
          models->at(asset)->images.at(source.metallicRoughnessImage);
      if (!s.imageKeys.contains(&image)) {
        s.imageKeys[&image] = assetDigest(image.bytes);
      }
      draw.metallicRoughness = s.imageKeys.at(&image) + ":linear";
      if (!s.textures.contains(draw.metallicRoughness)) {
        s.texture(draw.metallicRoughness, decode(image), false, update);
      }
    }
    draw.depth = -view.map(draw.material.model.map(mesh.center)).z();
    draw.uniform = int(s.draws.size());
    s.draws.push_back(std::move(draw));
  };
  std::size_t renderedEntityCount = 0;
  for (const auto *entry : orderedEntities) {
    const auto &entity = *entry;
    if (entity.light3d.has_value()) {
      const auto index = int(scene.ambientCount[3]);
      if (index >= MaxLights) {
        throw Error("resource_limit", "Scene light budget exceeded");
      }
      const auto m = world.at(entity.id);
      const auto position = m.map(QVector3D());
      const auto direction = m.mapVector({0, 0, 1}).normalized();
      if (const auto *dir = std::get_if<schema::NativeGameLight3DDirectional>(
              &*entity.light3d)) {
        scene.lightPositionRange[index] = {position.x(), position.y(),
                                           position.z(), -1.F};
        auto c = color(dir->color);
        scene.lightColorIntensity[index] = {
            c[0], c[1], c[2], static_cast<float>(dir->intensity)};
        scene.lightDirectionDecay[index] = {direction.x(), direction.y(),
                                            direction.z(), 2.F};
        scene.lightShadows[index] = {
            -1, 0, static_cast<float>(dir->shadowNormalBias.value_or(0.0)),
            static_cast<float>(dir->shadowBias.value_or(0.0))};
        scene.ambientCount[3] += 1;
      } else if (const auto *pt = std::get_if<schema::NativeGameLight3DPoint>(
                     &*entity.light3d)) {
        scene.lightPositionRange[index] = {position.x(), position.y(),
                                           position.z(),
                                           static_cast<float>(pt->range)};
        auto c = color(pt->color);
        scene.lightColorIntensity[index] = {
            c[0], c[1], c[2], static_cast<float>(pt->intensity)};
        scene.lightDirectionDecay[index] = {direction.x(), direction.y(),
                                            direction.z(),
                                            static_cast<float>(pt->decay)};
        scene.lightShadows[index] = {
            -1, 0, static_cast<float>(pt->shadowNormalBias.value_or(0.0)),
            static_cast<float>(pt->shadowBias.value_or(0.0))};
        scene.ambientCount[3] += 1;
      }
    }
    if (!entity.visual.has_value()) {
      continue;
    }
    const auto transform = world.at(entity.id);
    if (const auto *prim =
            std::get_if<schema::NativeGameVisualPrimitive>(&*entity.visual)) {
      const std::string shape(schema::toJsonString(prim->shape));
      const auto data = primitive(shape);
      auto &gpu = s.mesh("primitive:" + shape, data, {}, update);
      auto m = transform;
      m.scale(vector(prim->size));
      const auto mat = primitiveMaterial(*prim);
      append(gpu, material(mat, m, prim->receiveShadow.value_or(true)), mat, "",
             prim->castShadow.value_or(true));
      s.draws.back().depthWrite = true;
      ++renderedEntityCount;
    } else if (const auto *vis =
                   std::get_if<schema::NativeFrameEntity3DVisualModel>(
                       &*entity.visual)) {
      const auto &id = vis->assetId;
      if (!models || !models->contains(id)) {
        throw Error("asset", "Scene model is not prepared: " + id);
      }
      const auto &model = *models->at(id);
      const auto animationIndex = static_cast<std::size_t>(
          std::max<int64_t>(0, vis->animation.value_or(0)));
      const double animationTime =
          vis->animationTime.value_or(static_cast<double>(frame.tick) / 60.0);
      const bool animationLoop = vis->animationLoop.value_or(true);
      const auto pose =
          sampleModel(model, animationIndex, animationTime, animationLoop);
      const auto selectedNodes = selectedModelNodes(model);
      bool drewAny = false;
      for (std::size_t nodeIndex = 0; nodeIndex < model.nodes.size();
           ++nodeIndex) {
        const auto &node = model.nodes[nodeIndex];
        if (!selectedNodes[nodeIndex] || node.mesh < 0) {
          continue;
        }
        const auto nodeMatrix = matrix(pose.world.at(nodeIndex));
        const auto &primitives = model.meshes.at(node.mesh);
        for (std::size_t i = 0; i < primitives.size(); ++i) {
          const auto &source = primitives[i];
          const auto key =
              id + ":" + std::to_string(node.mesh) + ":" + std::to_string(i);
          State::Mesh *gpu = nullptr;
          if (node.skin < 0) {
            if (s.meshes.contains(key)) {
              gpu = &s.meshes.at(key);
            } else {
              std::vector<Vertex3D> vertices;
              vertices.reserve(source.vertices.size());
              for (const auto &v : source.vertices) {
                vertices.push_back({v.position[0], v.position[1], v.position[2],
                                    v.normal[0], v.normal[1], v.normal[2],
                                    v.uv[0], v.uv[1], v.color[0], v.color[1],
                                    v.color[2], v.color[3]});
              }
              gpu = &s.mesh(key, vertices, source.indices, update);
            }
          }
          if (node.skin >= 0) {
            std::vector<Vertex3D> vertices;
            vertices.reserve(source.vertices.size());
            for (const auto &v : source.vertices) {
              QVector3D position, normal;
              const QVector3D original(v.position[0], v.position[1],
                                       v.position[2]),
                  originalNormal(v.normal[0], v.normal[1], v.normal[2]);
              for (int joint = 0; joint < 4; ++joint) {
                if (v.weights[joint] <= 0) {
                  continue;
                }
                const auto jointTransform =
                    matrix(pose.joints.at(node.skin).at(v.joints[joint]));
                position += jointTransform.map(original) * v.weights[joint];
                normal += jointTransform.inverted().transposed().mapVector(
                              originalNormal) *
                          v.weights[joint];
              }
              normal.normalize();
              vertices.push_back({position.x(), position.y(), position.z(),
                                  normal.x(), normal.y(), normal.z(), v.uv[0],
                                  v.uv[1], v.color[0], v.color[1], v.color[2],
                                  v.color[3]});
            }
            gpu = &s.dynamicMesh("dynamic:skin:" + entity.id + ":" +
                                     std::to_string(nodeIndex) + ":" +
                                     std::to_string(i),
                                 vertices, source.indices, update);
          }
          ModelMaterial mat;
          if (source.material >= 0) {
            mat = model.materials.at(source.material);
          }
          append(*gpu,
                 material(mat,
                          node.skin >= 0 ? transform : transform * nodeMatrix,
                          vis->receiveShadow.value_or(true)),
                 mat, id, vis->castShadow.value_or(true));
          drewAny = true;
        }
      }
      if (drewAny) {
        ++renderedEntityCount;
      }
    }
  }
  // Projected decals share the scene's PBR material and shadow response.
  const auto &decals = s.decals.prepareTyped(frame, models, world, &document);
  for (const auto &decal : decals) {
    if (!images || !images->contains(decal.assetId)) {
      throw Error("asset",
                  "Scene decal image is not prepared: " + decal.assetId);
    }
    const auto key = "dynamic:decal:" + decal.entityId;
    std::vector<Vertex3D> vertices;
    vertices.reserve(decal.vertices->size());
    for (const auto &v : *decal.vertices) {
      vertices.push_back({v.x, v.y, v.z, v.nx, v.ny, v.nz, v.u, 1 - v.v});
    }
    if (vertices.empty()) {
      continue;
    }
    auto &mesh = s.dynamicMesh(key, vertices, {}, update);
    ModelMaterial mat;
    mat.metallic = 0;
    mat.roughness = 1;
    mat.color = {1, 1, 1, decal.opacity};
    mat.alphaMode = "BLEND";
    mat.doubleSided = false;
    mat.baseColorSampler.wrapS = 33071;
    mat.baseColorSampler.wrapT = 33071;
    append(mesh, material(mat, QMatrix4x4(), true), mat, "", false, true);
    auto &draw = s.draws.back();
    draw.base = "image:" + decal.assetId + ":srgb";
    s.texture(
        draw.base,
        images->at(decal.assetId).convertToFormat(QImage::Format_RGBA8888),
        true, update);
  }
  ParticleCamera3D particleCamera;
  particleCamera.viewProjection = scene.viewProjection.matrix();
  particleCamera.view = view;
  const auto inverseView = view.inverted();
  particleCamera.right = inverseView.mapVector({1, 0, 0});
  particleCamera.up = inverseView.mapVector({0, 1, 0});
  particleCamera.position = eye;
  particleCamera.pixelSize = s.size;
  particleCamera.linearDepth = s.linearDepth.get();
  particleCamera.depthSampler = s.clampSampler.get();
  particleCamera.fogColor = {scene.fogColorEnabled[0], scene.fogColorEnabled[1],
                             scene.fogColorEnabled[2],
                             scene.fogColorEnabled[3]};
  particleCamera.fogSettings = {scene.fogSettings[0], scene.fogSettings[1],
                                scene.fogSettings[2], scene.fogSettings[3]};
  for (const auto &draw : s.draws) {
    if (draw.material.surface[3] > 1.5F && !draw.decal) {
      particleCamera.transparentDepths.push_back(draw.depth);
    }
  }
  s.effects.prepareTyped(rhi, update, s.transparentPass.get(), frame,
                         particleCamera);
  // One emitter may occupy multiple transparency runs. Keep every run
  // in a distinct buffer until all queued draws have completed.
  std::size_t particleMeshSlot = 0;
  for (const auto &batch : s.effects.meshBatches()) {
    if (batch.vertices.empty()) {
      continue;
    }
    std::vector<Vertex3D> vertices;
    vertices.reserve(batch.vertices.size());
    for (const auto &v : batch.vertices) {
      vertices.push_back(
          {v.x, v.y, v.z, v.nx, v.ny, v.nz, 0, 0, v.r, v.g, v.b, v.a});
    }
    auto &mesh =
        s.dynamicMesh("dynamic:particle:" + std::to_string(particleMeshSlot++),
                      vertices, {}, update);
    ModelMaterial source;
    source.color = {1, 1, 1, 1};
    source.roughness = .8F;
    source.metallic = 0;
    source.alphaMode = "BLEND";
    source.doubleSided = false;
    auto m = material(source, QMatrix4x4(), false);
    m.flags[3] = batch.unlit ? 1.F : 0.F;
    append(mesh, m, source, "", false);
    auto &draw = s.draws.back();
    draw.depth = batch.depth;
    draw.additive = batch.additive;
  }
  s.trimDynamicMeshes();
  s.planShadows(scene, env, orderedEntities, view, projection, world, update);
  QByteArray materials(int(s.draws.size()) * s.materialStride, 0);
  for (const auto &draw : s.draws) {
    std::memcpy(materials.data() + draw.uniform * s.materialStride,
                &draw.material, sizeof(MaterialUniform));
  }
  if (!materials.isEmpty()) {
    update->updateDynamicBuffer(s.materialBuffer.get(), 0, materials.size(),
                                materials.constData());
  }
  update->updateDynamicBuffer(s.sceneBuffer.get(), 0, sizeof(scene), &scene);
  CopyUniform copy;
  copy.correction = rhi->clipSpaceCorrMatrix();
  copy.parameters = {rhi->isYUpInFramebuffer() ? 1.F : 0.F, 0, 0, 0};
  update->updateDynamicBuffer(s.copyBuffer.get(), 0, sizeof(copy), &copy);
  update->uploadTexture(s.hud.get(),
                        paintHud3DTyped(document, frame, s.size, fonts));
  const auto background = color(env.background);
  const auto shadowStats = s.renderShadows(cb, update);
  cb->beginPass(
      s.hdrTarget.get(),
      QColor::fromRgbF(background[0], background[1], background[2], 1), {1, 0},
      update);
  s.sky.drawBackground(cb);
  std::size_t triangles = 0;
  for (auto &draw : s.draws) {
    if (draw.material.surface[3] < 1.5F && !draw.decal) {
      s.draw(cb, draw, false);
      triangles += (draw.mesh->indexCount ? draw.mesh->indexCount
                                          : draw.mesh->vertexCount) /
                   3;
    }
  }
  for (auto &draw : s.draws) {
    if (draw.decal) {
      s.draw(cb, draw, false);
      triangles += draw.mesh->vertexCount / 3;
    }
  }
  cb->endPass();
  struct TransparentItem {
    float depth;
    State::Draw *draw;
    std::size_t particle;
  };
  std::vector<TransparentItem> transparent;
  for (auto &draw : s.draws) {
    if (draw.material.surface[3] > 1.5F && !draw.decal) {
      transparent.push_back({draw.depth, &draw, 0});
    }
  }
  for (std::size_t i = 0; i < s.effects.batches().size(); ++i) {
    transparent.push_back({s.effects.batches()[i].depth, nullptr, i});
  }
  std::stable_sort(
      transparent.begin(), transparent.end(),
      [](const auto &a, const auto &b) { return a.depth > b.depth; });
  if (!transparent.empty()) {
    cb->beginPass(s.transparentTarget.get(), Qt::black, {1, 0});
    for (const auto &item : transparent) {
      if (item.draw) {
        s.draw(cb, *item.draw, true);
        triangles +=
            (item.draw->mesh->indexCount ? item.draw->mesh->indexCount
                                         : item.draw->mesh->vertexCount) /
            3;
      } else {
        s.effects.drawBatch(cb, item.particle);
        triangles += s.effects.batches()[item.particle].count / 3;
      }
    }
    cb->endPass();
  }
  auto *final = s.post.renderTyped(rhi, cb, s.hdr.get(), s.size, env);
  s.copy(cb, output, final);
  const auto postReport = s.post.reportTyped();
  const auto skyReport = s.sky.reportTyped();
  const std::size_t postPasses =
      postReport.active
          ? (4 + (postReport.bloom ? 13 : 0) + (postReport.vignette ? 1 : 0))
          : 0;
  const auto shadowBytes = [](const auto &texture) {
    return std::size_t(texture->pixelSize().width()) *
           texture->pixelSize().height() * std::max(1, texture->arraySize()) *
           4;
  };
  const std::size_t sceneDrawCalls = s.draws.size() + s.effects.batches().size();
  const std::size_t fullscreenDrawCalls = postPasses + 3;
  const auto *cube = s.sky.cubeTexture();
  std::size_t skyTexBytes =
      cube ? std::size_t(cube->pixelSize().width()) * cube->pixelSize().height() *
                 6 * 8
           : 0;
  if (s.sky.environmentTexture()) {
    skyTexBytes += 2ULL * 768ULL * 1024ULL * 8ULL;
  }
  RenderReport report;
  report.dimension = "3d";
  report.tick = static_cast<std::uint64_t>(std::max<int64_t>(0, frame.tick));
  report.drawCalls = sceneDrawCalls;
  report.entitiesRendered = renderedEntityCount;
  report.decalsRendered = decals.size();
  report.particleBatches = s.effects.batches().size();
  report.sky = skyReport;
  report.postfx = postReport;
  const auto setExtra = [&](const char *key, std::string raw) {
    report.extras.emplace(key, schema::OpaqueJson{std::move(raw)});
  };
  setExtra("passes", std::to_string(postPasses));
  setExtra("targetBytes", std::to_string(computePostFXTargetBytes(s.size)));
  setExtra("maxTargetBytes", std::to_string(PostFXMaxTargetBytes));
  setExtra("smaa", "\"1x-medium\"");
  setExtra("bloomMips", "5");
  setExtra("__skyDetails",
           "{\"builds\":" + std::to_string(s.skyBuilds) +
               ",\"textureBytes\":" + std::to_string(skyTexBytes) +
               ",\"enabled\":" + (skyReport.iblReady ? "true" : "false") +
               ",\"maxMip\":" + std::to_string(Sky3D::MaxMip) +
               ",\"ggxSamples\":" + std::to_string(Sky3D::GgxSamples) + "}");
  setExtra("shadowTextureBytes",
           std::to_string(shadowBytes(s.directionalDepth) +
                          shadowBytes(s.pointDepth)));
  setExtra("scenePipelineCount",
           std::to_string(s.pipelines.size() + s.shadowPipelines.size()));
  setExtra("sceneMeshCount", std::to_string(s.meshes.size()));
  setExtra("dynamicMeshAllocations", std::to_string(s.dynamicMeshAllocations));
  setExtra("sceneImageTextureCount", std::to_string(s.textures.size()));
  setExtra("camera", formatCameraJson(camera));
  setExtra("vertices", std::to_string(triangles * 3));
  setExtra("triangles", std::to_string(triangles));
  setExtra("particleBytes", std::to_string(s.effects.vertexBytes()));
  setExtra("decalDiagnostics", jsonStringArray(s.decals.diagnostics()));
  setExtra("meshBytes", std::to_string(s.meshBytes));
  setExtra("texturePixels", std::to_string(s.texturePixels));
  setExtra("imageGpuBytes", std::to_string(s.textureBytes));
  setExtra("imageGpuByteBudget", std::to_string(TextureByteBudget));
  setExtra("sceneTriangles", std::to_string(triangles));
  setExtra("shadowTriangles", std::to_string(shadowStats.triangles));
  setExtra("sceneDrawCalls", std::to_string(sceneDrawCalls));
  setExtra("shadowDrawCalls", std::to_string(shadowStats.drawCalls));
  setExtra("fullscreenDrawCalls", std::to_string(fullscreenDrawCalls));
  setExtra("totalDrawCalls",
           std::to_string(sceneDrawCalls + shadowStats.drawCalls +
                          fullscreenDrawCalls));
  setExtra("totalTriangles",
           std::to_string(triangles + shadowStats.triangles +
                          fullscreenDrawCalls));
  setExtra("geometryCountScope",
           jsonQuote("scene and shadow geometry; fullscreen adds postFX, sky, "
                     "final copy and HUD"));
  setExtra("shadowLayers", std::to_string(s.shadowMatrices.size()));
  setExtra("lights", std::to_string(int(scene.ambientCount[3])));
  setExtra("width", std::to_string(s.size.width()));
  setExtra("height", std::to_string(s.size.height()));
  setExtra("pipeline", "\"linear-hdr-pbr\"");
  return report;
}
} // namespace nodetool::game
