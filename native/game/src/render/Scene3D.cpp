#include "Scene3D.h"
#include "Decals3D.h"
#include "Effects3D.h"
#include "ForwardPbrPass3D.h"
#include "PostFX3D.h"
#include "Prepass3D.h"
#include "Scene3DPassTypes.h"
#include "SelectedModelNodes.h"
#include "ShadowPass3D.h"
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
#include <cstdio>
#include <cstring>
#include <iomanip>
#include <locale>
#include <numbers>
#include <qfloat16.h>
#include <set>
#include <sstream>
#include <string_view>
#include <vector>

namespace nodetool::game {
namespace {

constexpr std::size_t MeshByteBudget = 128ULL * 1024ULL * 1024ULL;
constexpr std::size_t DynamicMeshByteBudget = 32ULL * 1024ULL * 1024ULL;
constexpr std::size_t MaxDynamicMeshEntries = 256;
constexpr std::size_t TexturePixelBudget = 64ULL * 1024ULL * 1024ULL;
constexpr std::size_t TextureByteBudget = 256ULL * 1024ULL * 1024ULL;
constexpr std::uint64_t PostFXMaxTargetBytes = 512ULL * 1024 * 1024;

struct alignas(16) CopyUniform {
  SceneGpuMatrix3D correction;
  SceneVec4 parameters{};
};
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

QImage decodeImage(const ModelImage &source) {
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
    if (const auto *fp = std::get_if<schema::NativeGameFirstPersonCamera>(
            &*document.camera)) {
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
  bytes +=
      2ULL * std::uint64_t(mip.width()) * std::uint64_t(mip.height()) * 8ULL;
  for (int i = 0; i < 5; ++i) {
    bytes +=
        2ULL * std::uint64_t(mip.width()) * std::uint64_t(mip.height()) * 8ULL;
    mip = QSize((mip.width() + 1) / 2, (mip.height() + 1) / 2);
  }
  const auto full = std::uint64_t(size.width()) * std::uint64_t(size.height());
  bytes += full * (5ULL * 8ULL + 4ULL);
  return bytes;
}

void pushTriangle(std::vector<SceneVertex3D> &vertices, QVector3D a,
                  QVector3D b, QVector3D c) {
  const auto n = QVector3D::normal(b - a, c - a);
  vertices.push_back({a.x(), a.y(), a.z(), n.x(), n.y(), n.z(), 0, 0});
  vertices.push_back({b.x(), b.y(), b.z(), n.x(), n.y(), n.z(), 0, 0});
  vertices.push_back({c.x(), c.y(), c.z(), n.x(), n.y(), n.z(), 0, 0});
}

std::vector<SceneVertex3D> buildPrimitiveMesh(const std::string &shape) {
  std::vector<SceneVertex3D> result;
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
      pushTriangle(result, p[index[i]], p[index[i + 1]], p[index[i + 2]]);
    }
  } else {
    constexpr int rings = 16;
    constexpr int segments = 24;
    const auto point = [&](int ring, int segment) {
      const float latitude = -std::numbers::pi_v<float> / 2 +
                             std::numbers::pi_v<float> * ring / rings;
      const float longitude =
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
        pushTriangle(result, point(y, x), point(y + 1, x), point(y + 1, x + 1));
        pushTriangle(result, point(y, x), point(y + 1, x + 1), point(y, x + 1));
      }
    }
  }
  return result;
}

void resolveWorldTransformsAndOrder(
    const schema::NativeFrame3D &frame, DecalTransforms3D &world,
    std::vector<const schema::NativeFrameEntity3D *> &orderedEntities) {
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
    const std::uint64_t rank =
        (it != frame.authoredOrder.end() && it->second >= 0)
            ? static_cast<std::uint64_t>(it->second)
            : std::uint64_t(-1);
    order.emplace_back(rank, &entity);
  }
  std::stable_sort(
      order.begin(), order.end(),
      [](const auto &a, const auto &b) { return a.first < b.first; });
  orderedEntities.clear();
  orderedEntities.reserve(order.size());
  for (const auto &entry : order) {
    orderedEntities.push_back(entry.second);
  }
}

} // namespace

struct Scene3D::State {
  QRhi *rhi = nullptr;
  QSize size;
  int outputSamples = 0;
  std::unique_ptr<QRhiBuffer> sceneBuffer;
  std::unique_ptr<QRhiBuffer> materialBuffer;
  std::unique_ptr<QRhiBuffer> copyBuffer;
  int materialStride = 0;
  std::unique_ptr<QRhiTexture> dfg;
  std::unique_ptr<QRhiTexture> hud;
  std::unique_ptr<QRhiSampler> clampSampler;
  std::unique_ptr<QRhiSampler> shadowSampler;

  std::map<std::string, SceneTextureEntry3D> textures;
  std::map<const ModelImage *, std::string> imageKeys;
  SceneSamplerCache3D samplers;
  std::map<std::string, SceneMesh3D> meshes;
  std::unique_ptr<QRhiGraphicsPipeline> copyPipeline;
  std::unique_ptr<QRhiGraphicsPipeline> hudPipeline;
  std::unique_ptr<QRhiShaderResourceBindings> copyBindings;
  std::unique_ptr<QRhiShaderResourceBindings> hudBindings;

  std::shared_ptr<const SceneModels3D> models;
  std::shared_ptr<const RenderImages> images;
  std::size_t meshBytes = 0;
  std::size_t dynamicMeshBytes = 0;
  std::size_t dynamicMeshCount = 0;
  std::size_t dynamicMeshAllocations = 0;
  std::size_t texturePixels = 0;
  std::size_t textureBytes = 0;
  std::uint64_t frameIndex = 0;
  std::uint64_t dynamicAccessOrder = 0;
  bool defaultsUploaded = false;
  QRhiTexture *copiedTexture = nullptr;

  ShadowPass3D shadowPass;
  Prepass3D prepass;
  ForwardPbrPass3D forwardPass;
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

  std::vector<SceneDraw3D> draws;
  std::vector<std::string> entityIdTable;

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
    SceneTextureEntry3D target;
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
        lookup[i] = qfloat16(srgbChannelToLinear(float(i) / 255));
      }
      for (int y = 0; y < image.height(); ++y) {
        const auto *row = image.constScanLine(y);
        for (int x = 0; x < image.width(); ++x) {
          const auto px = static_cast<std::size_t>(x);
          const std::array<qfloat16, 4> pixel = {
              lookup[row[px * 4]], lookup[row[px * 4 + 1]],
              lookup[row[px * 4 + 2]], qfloat16(float(row[px * 4 + 3]) / 255)};
          std::memcpy(decoded.data() +
                          (static_cast<std::size_t>(y) *
                               static_cast<std::size_t>(image.width()) +
                           px) *
                              8,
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

  SceneMesh3D &mesh(const std::string &id,
                    const std::vector<SceneVertex3D> &vertices,
                    const std::vector<std::uint32_t> &indices,
                    QRhiResourceUpdateBatch *update) {
    auto found = meshes.find(id);
    if (found != meshes.end()) {
      return found->second;
    }
    const std::size_t bytes = vertices.size() * sizeof(SceneVertex3D) +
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
    SceneMesh3D result;
    result.vertexCount = static_cast<int>(vertices.size());
    result.indexCount = static_cast<int>(indices.size());
    result.vertices.reset(
        rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer,
                       static_cast<int>(vertices.size() * sizeof(SceneVertex3D))));
    if (!result.vertices->create()) {
      throw Error("render", "Scene vertex buffer allocation failed");
    }
    update->uploadStaticBuffer(result.vertices.get(), vertices.data());
    if (!indices.empty()) {
      result.indices.reset(rhi->newBuffer(
          QRhiBuffer::Immutable, QRhiBuffer::IndexBuffer,
          static_cast<int>(indices.size() * sizeof(std::uint32_t))));
      if (!result.indices->create()) {
        throw Error("render", "Scene index buffer allocation failed");
      }
      update->uploadStaticBuffer(result.indices.get(), indices.data());
    }
    QVector3D minimum(vertices.front().x, vertices.front().y,
                      vertices.front().z);
    QVector3D maximum = minimum;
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

  SceneMesh3D &dynamicMesh(const std::string &key,
                           const std::vector<SceneVertex3D> &vertices,
                           const std::vector<std::uint32_t> &indices,
                           QRhiResourceUpdateBatch *updates) {
    const auto bytes = vertices.size() * sizeof(SceneVertex3D) +
                       indices.size() * sizeof(std::uint32_t);
    auto found = meshes.find(key);
    if (found != meshes.end() &&
        (found->second.vertexCount != static_cast<int>(vertices.size()) ||
         found->second.indexCount != static_cast<int>(indices.size()))) {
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
      SceneMesh3D result;
      result.vertexCount = static_cast<int>(vertices.size());
      result.indexCount = static_cast<int>(indices.size());
      result.bytes = bytes;
      result.dynamic = true;
      result.vertices.reset(rhi->newBuffer(
          QRhiBuffer::Dynamic, QRhiBuffer::VertexBuffer,
          static_cast<int>(vertices.size() * sizeof(SceneVertex3D))));
      if (!result.vertices->create()) {
        throw Error("render", "Scene dynamic vertex allocation failed");
      }
      if (!indices.empty()) {
        result.indices.reset(rhi->newBuffer(
            QRhiBuffer::Immutable, QRhiBuffer::IndexBuffer,
            static_cast<int>(indices.size() * sizeof(std::uint32_t))));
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
    updates->updateDynamicBuffer(
        found->second.vertices.get(), 0,
        static_cast<int>(vertices.size() * sizeof(SceneVertex3D)),
        vertices.data());
    QVector3D minimum(vertices.front().x, vertices.front().y,
                      vertices.front().z);
    QVector3D maximum = minimum;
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

  void initialize(QRhi *device, int sampleCount) {
    rhi = device;
    materialStride = rhi->ubufAligned(sizeof(MaterialUniform3D));
    sceneBuffer.reset(rhi->newBuffer(
        QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(SceneUniform3D)));
    materialBuffer.reset(rhi->newBuffer(QRhiBuffer::Dynamic,
                                        QRhiBuffer::UniformBuffer,
                                        kMaxSceneDraws * materialStride));
    copyBuffer.reset(rhi->newBuffer(
        QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(CopyUniform)));
    if (!sceneBuffer->create() || !materialBuffer->create() ||
        !copyBuffer->create()) {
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
    dfg.reset(rhi->newTexture(QRhiTexture::RGBA16F, {16, 16}));
    if (!dfg->create()) {
      throw Error("render", "Scene lighting target allocation failed");
    }
    shadowPass.initialize(rhi);
    outputSamples = sampleCount;
  }

  void resize(QSize dimensions) {
    if (size == dimensions) {
      return;
    }
    copyPipeline.reset();
    hudPipeline.reset();
    copyBindings.reset();
    hudBindings.reset();
    forwardPass.resize(rhi, dimensions);
    hud.reset(rhi->newTexture(QRhiTexture::RGBA8, dimensions));
    if (!hud->create()) {
      throw Error("render", "Scene HDR target allocation failed");
    }
    size = dimensions;
  }

  void syncAssetCaches(const std::shared_ptr<const SceneModels3D> &newModels,
                       const std::shared_ptr<const RenderImages> &newImages,
                       const schema::NativeGame3dDocument &document,
                       const schema::NativeFrame3D &frame,
                       QRhiResourceUpdateBatch *update) {
    if (models != newModels || images != newImages) {
      forwardPass.invalidatePipelinesAndBindings();
      shadowPass.invalidateBindings();
      prepass.invalidateBindings();
      meshes.clear();
      textures.clear();
      imageKeys.clear();
      meshBytes = 0;
      dynamicMeshBytes = 0;
      dynamicMeshCount = 0;
      dynamicCacheScope.reset();
      texturePixels = 0;
      textureBytes = 0;
      defaultsUploaded = false;
      models = newModels;
      images = newImages;
      decals.clear();
    }
    const std::string activeSceneId =
        frame.sceneId.empty() ? document.initialSceneId : frame.sceneId;
    const DynamicCacheScope scope{document.id, document.revision, activeSceneId,
                                  frame.generation};
    if (!dynamicCacheScope.has_value() || *dynamicCacheScope != scope) {
      clearDynamicMeshes();
      dynamicCacheScope = scope;
    }
    ++frameIndex;
    QImage white(1, 1, QImage::Format_RGBA8888);
    white.fill(Qt::white);
    texture("white", white, false, update);
    QImage normalImg(1, 1, QImage::Format_RGBA8888);
    normalImg.fill(QColor(128, 128, 255));
    texture("normal", normalImg, false, update);
  }

  void uploadDefaultDfgIfNeeded(QRhiResourceUpdateBatch *update) {
    if (defaultsUploaded) {
      return;
    }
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
    for (qsizetype pixel = 0; pixel < 256; ++pixel) {
      std::memcpy(rgba.data() + pixel * 8, rg.constData() + pixel * 4, 4);
      rgba[pixel * 8 + 7] = char(0x3c);
    }
    update->uploadTexture(
        dfg.get(),
        QRhiTextureUploadDescription({QRhiTextureUploadEntry(
            0, 0, QRhiTextureSubresourceUploadDescription(rgba))}));
    defaultsUploaded = true;
  }

  void appendDraw(SceneMesh3D &gpuMesh, MaterialUniform3D matUniform,
                  const ModelMaterial &source, const std::string &asset,
                  const QMatrix4x4 &view, QRhiResourceUpdateBatch *update,
                  bool cast, bool decal = false,
                  std::string entityId = {},
                  std::uint32_t entityPickId = 0) {
    if (draws.size() >= static_cast<std::size_t>(kMaxSceneDraws)) {
      throw Error("resource_limit", "Scene draw budget exceeded");
    }
    SceneDraw3D draw;
    draw.mesh = &gpuMesh;
    draw.material = std::move(matUniform);
    draw.entityId = std::move(entityId);
    draw.entityPickId = entityPickId;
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
      if (!imageKeys.contains(&image)) {
        imageKeys[&image] = assetDigest(image.bytes);
      }
      draw.base = imageKeys.at(&image) + ":srgb";
      if (!textures.contains(draw.base)) {
        texture(draw.base, decodeImage(image), true, update);
      }
    }
    if (source.normalImage >= 0) {
      const auto &image = models->at(asset)->images.at(source.normalImage);
      if (!imageKeys.contains(&image)) {
        imageKeys[&image] = assetDigest(image.bytes);
      }
      draw.normal = imageKeys.at(&image) + ":linear";
      if (!textures.contains(draw.normal)) {
        texture(draw.normal, decodeImage(image), false, update);
      }
    }
    if (source.metallicRoughnessImage >= 0) {
      const auto &image =
          models->at(asset)->images.at(source.metallicRoughnessImage);
      if (!imageKeys.contains(&image)) {
        imageKeys[&image] = assetDigest(image.bytes);
      }
      draw.metallicRoughness = imageKeys.at(&image) + ":linear";
      if (!textures.contains(draw.metallicRoughness)) {
        texture(draw.metallicRoughness, decodeImage(image), false, update);
      }
    }
    draw.depth = -view.map(draw.material.model.map(gpuMesh.center)).z();
    draw.uniform = static_cast<int>(draws.size());
    draws.push_back(std::move(draw));
  }

  std::size_t collectEntityDraws(
      const schema::NativeFrame3D &frame,
      const std::vector<const schema::NativeFrameEntity3D *> &orderedEntities,
      const DecalTransforms3D &world, const QMatrix4x4 &view,
      QRhiResourceUpdateBatch *update) {
    draws.clear();
    entityIdTable.clear();
    entityIdTable.emplace_back(); // 0 = background / sky
    std::size_t renderedEntityCount = 0;

    for (const auto *entry : orderedEntities) {
      const auto &entity = *entry;
      if (!entity.visual.has_value()) {
        continue;
      }
      const auto transform = world.at(entity.id);
      if (const auto *prim = std::get_if<schema::NativeGameVisualPrimitive>(
              &*entity.visual)) {
        const auto pickId = static_cast<std::uint32_t>(entityIdTable.size());
        entityIdTable.push_back(entity.id);
        const std::string shape(schema::toJsonString(prim->shape));
        const auto data = buildPrimitiveMesh(shape);
        auto &gpu = mesh("primitive:" + shape, data, {}, update);
        auto m = transform;
        m.scale(vector(prim->size));
        const auto mat = ForwardPbrPass3D::buildPrimitiveMaterial(*prim);
        appendDraw(gpu,
                   ForwardPbrPass3D::buildMaterialUniform(
                       mat, m, prim->receiveShadow.value_or(true)),
                   mat, "", view, update, prim->castShadow.value_or(true),
                   false, entity.id, pickId);
        draws.back().depthWrite = true;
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
        std::uint32_t pickId = 0;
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
            SceneMesh3D *gpu = nullptr;
            if (node.skin < 0) {
              if (meshes.contains(key)) {
                gpu = &meshes.at(key);
              } else {
                std::vector<SceneVertex3D> vertices;
                vertices.reserve(source.vertices.size());
                for (const auto &v : source.vertices) {
                  vertices.push_back({v.position[0], v.position[1],
                                      v.position[2], v.normal[0], v.normal[1],
                                      v.normal[2], v.uv[0], v.uv[1], v.color[0],
                                      v.color[1], v.color[2], v.color[3]});
                }
                gpu = &mesh(key, vertices, source.indices, update);
              }
            } else {
              std::vector<SceneVertex3D> vertices;
              vertices.reserve(source.vertices.size());
              for (const auto &v : source.vertices) {
                QVector3D position, normal;
                const QVector3D original(v.position[0], v.position[1],
                                         v.position[2]);
                const QVector3D originalNormal(v.normal[0], v.normal[1],
                                               v.normal[2]);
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
              gpu = &dynamicMesh("dynamic:skin:" + entity.id + ":" +
                                     std::to_string(nodeIndex) + ":" +
                                     std::to_string(i),
                                 vertices, source.indices, update);
            }
            if (pickId == 0) {
              pickId = static_cast<std::uint32_t>(entityIdTable.size());
              entityIdTable.push_back(entity.id);
            }
            ModelMaterial mat;
            if (source.material >= 0) {
              mat = model.materials.at(source.material);
            }
            appendDraw(*gpu,
                       ForwardPbrPass3D::buildMaterialUniform(
                           mat,
                           node.skin >= 0 ? transform : transform * nodeMatrix,
                           vis->receiveShadow.value_or(true)),
                       mat, id, view, update, vis->castShadow.value_or(true),
                       false, entity.id, pickId);
            drewAny = true;
          }
        }
        if (drewAny) {
          ++renderedEntityCount;
        }
      }
    }
    return renderedEntityCount;
  }

  void copyFinalAndHud(QRhiCommandBuffer *cb, QRhiRenderTarget *output,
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
            loadSceneShader(":/game/shaders/scene_copy.vert.qsb")},
           {QRhiShaderStage::Fragment,
            loadSceneShader(blend ? ":/game/shaders/scene_hud.frag.qsb"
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

void Scene3D::setEntityPickingEnabled(bool enabled) {
  entityPickingEnabled_ = enabled;
}

bool Scene3D::entityPickingEnabled() const { return entityPickingEnabled_; }

std::optional<std::string> Scene3D::pickEntityId(int pixelX, int pixelY) const {
  return state_->prepass.pickEntityId(pixelX, pixelY);
}

std::optional<std::string>
Scene3D::pickEntity(QRhi *rhi, QSize viewportSize,
                    const schema::NativeGame3dDocument &document,
                    const schema::NativeFrame3D &frame,
                    const std::shared_ptr<const SceneModels3D> &models,
                    const std::shared_ptr<const RenderImages> &images,
                    int pixelX, int pixelY) {
  if (!rhi || viewportSize.width() <= 0 || viewportSize.height() <= 0) {
    return std::nullopt;
  }
  if (state_->rhi != rhi) {
    state_ = std::make_unique<State>();
    state_->initialize(rhi, 1);
  }
  auto &s = *state_;

  QRhiCommandBuffer *cb = nullptr;
  if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess) {
    throw Error("render", "Prepass offscreen frame begin failed");
  }
  try {
    auto *update = rhi->nextResourceUpdateBatch();
    s.syncAssetCaches(models, images, document, frame, update);

    const auto camera = resolveCamera3D(document, frame);
    const auto eye = vector(camera.position);
    const auto destination = vector(camera.target);
    const auto up =
        camera.up.has_value() ? vector(*camera.up) : QVector3D(0, 1, 0);
    QMatrix4x4 view, projection;
    view.lookAt(eye, destination, up);
    const float near = static_cast<float>(camera.near.value_or(.05));
    const float far = static_cast<float>(camera.far.value_or(10000.0));
    projection.perspective(
        static_cast<float>(camera.fov),
        float(viewportSize.width()) / std::max(1, viewportSize.height()), near,
        far);
    const QMatrix4x4 viewProjection =
        rhi->clipSpaceCorrMatrix() * projection * view;

    DecalTransforms3D world;
    std::vector<const schema::NativeFrameEntity3D *> orderedEntities;
    resolveWorldTransformsAndOrder(frame, world, orderedEntities);
    (void)s.collectEntityDraws(frame, orderedEntities, world, view, update);
    s.trimDynamicMeshes();

    PrepassInput3D prepassInput;
    prepassInput.rhi = rhi;
    prepassInput.cb = cb;
    prepassInput.size = viewportSize;
    prepassInput.viewProjection = viewProjection;
    prepassInput.textures = &s.textures;
    prepassInput.samplers = &s.samplers;
    prepassInput.draws = &s.draws;
    prepassInput.entityIdTable = &s.entityIdTable;
    prepassInput.requestReadback = true;
    (void)s.prepass.execute(prepassInput, update);
  } catch (...) {
    (void)rhi->endOffscreenFrame();
    throw;
  }
  if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) {
    throw Error("render", "Prepass offscreen frame end failed");
  }
  rhi->finish();
  return s.prepass.pickEntityId(pixelX, pixelY);
}

RenderReport
Scene3D::renderTyped(QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *output,
                     const schema::NativeGame3dDocument &document,
                     const schema::NativeFrame3D &frame,
                     const std::shared_ptr<const SceneModels3D> &models,
                     const std::shared_ptr<const RenderImages> &images,
                     const std::shared_ptr<const RenderFonts> &fonts) {
  if (state_->rhi != rhi || state_->outputSamples != output->sampleCount()) {
    state_ = std::make_unique<State>();
    state_->initialize(rhi, output->sampleCount());
  }
  auto &s = *state_;
  s.resize(output->pixelSize());
  auto *update = rhi->nextResourceUpdateBatch();
  s.syncAssetCaches(models, images, document, frame, update);
  s.uploadDefaultDfgIfNeeded(update);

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

  SceneUniform3D scene;
  const QMatrix4x4 viewProjection =
      rhi->clipSpaceCorrMatrix() * projection * view;
  scene.viewProjection = viewProjection;
  scene.view = view;
  scene.inverseViewProjection = scene.viewProjection.inverted();
  scene.cameraNear = {eye.x(), eye.y(), eye.z(), near};
  scene.targetFar = {destination.x(), destination.y(), destination.z(), far};
  const auto ambient = parseLinearColor(env.ambient.color);
  const float ambientIntensity = static_cast<float>(env.ambient.intensity);
  scene.ambientCount = {ambient[0] * ambientIntensity,
                        ambient[1] * ambientIntensity,
                        ambient[2] * ambientIntensity, 0};
  scene.backend = {rhi->isClipDepthZeroToOne() ? 1.F : 0.F,
                   rhi->isYUpInFramebuffer() ? 1.F : -1.F,
                   float(s.size.width()), float(s.size.height())};
  if (env.fog.has_value()) {
    const auto &fog = *env.fog;
    scene.fogColorEnabled = parseLinearColor(fog.color, 1);
    scene.fogSettings = {static_cast<float>(fog.density),
                         static_cast<float>(fog.baseHeight),
                         fog.omittedFields_.test(4)
                             ? 1.F
                             : static_cast<float>(fog.heightFalloff),
                         static_cast<float>(fog.maxOpacity)};
  }

  DecalTransforms3D world;
  std::vector<const schema::NativeFrameEntity3D *> orderedEntities;
  resolveWorldTransformsAndOrder(frame, world, orderedEntities);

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
    s.forwardPass.invalidatePipelinesAndBindings();
    s.skyTexture = s.sky.environmentTexture();
  }
  scene.environment = {s.skyTexture ? 1.F : 0.F, s.sky.intensity(), 8, 0};

  SkyCamera3D skyCamera;
  skyCamera.inverseViewProjection = scene.inverseViewProjection.matrix();
  skyCamera.cameraPosition = eye;
  skyCamera.pixelSize = s.size;
  skyCamera.far = far;
  s.sky.prepareBackground(update, s.forwardPass.hdrPassDescriptor(), skyCamera);

  ForwardPbrPass3D::packLights(scene, orderedEntities, world);
  const std::size_t renderedEntityCount =
      s.collectEntityDraws(frame, orderedEntities, world, view, update);

  // Projected decals share the scene's PBR material and shadow response.
  const auto &decals = s.decals.prepareTyped(frame, models, world, &document);
  for (const auto &decal : decals) {
    if (!images || !images->contains(decal.assetId)) {
      throw Error("asset",
                  "Scene decal image is not prepared: " + decal.assetId);
    }
    const auto key = "dynamic:decal:" + decal.entityId;
    std::vector<SceneVertex3D> vertices;
    vertices.reserve(decal.vertices->size());
    for (const auto &v : *decal.vertices) {
      vertices.push_back({v.x, v.y, v.z, v.nx, v.ny, v.nz, v.u, 1 - v.v});
    }
    if (vertices.empty()) {
      continue;
    }
    auto &gpuMesh = s.dynamicMesh(key, vertices, {}, update);
    ModelMaterial mat;
    mat.metallic = 0;
    mat.roughness = 1;
    mat.color = {1, 1, 1, decal.opacity};
    mat.alphaMode = "BLEND";
    mat.doubleSided = false;
    mat.baseColorSampler.wrapS = 33071;
    mat.baseColorSampler.wrapT = 33071;
    s.appendDraw(gpuMesh,
                 ForwardPbrPass3D::buildMaterialUniform(mat, QMatrix4x4(), true),
                 mat, "", view, update, false, true);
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
  particleCamera.linearDepth = s.forwardPass.linearDepthTexture();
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
  s.effects.prepareTyped(rhi, update, s.forwardPass.transparentPassDescriptor(),
                         frame, particleCamera);
  // One emitter may occupy multiple transparency runs. Keep every run
  // in a distinct buffer until all queued draws have completed.
  std::size_t particleMeshSlot = 0;
  for (const auto &batch : s.effects.meshBatches()) {
    if (batch.vertices.empty()) {
      continue;
    }
    std::vector<SceneVertex3D> vertices;
    vertices.reserve(batch.vertices.size());
    for (const auto &v : batch.vertices) {
      vertices.push_back(
          {v.x, v.y, v.z, v.nx, v.ny, v.nz, 0, 0, v.r, v.g, v.b, v.a});
    }
    auto &gpuMesh =
        s.dynamicMesh("dynamic:particle:" + std::to_string(particleMeshSlot++),
                      vertices, {}, update);
    ModelMaterial source;
    source.color = {1, 1, 1, 1};
    source.roughness = .8F;
    source.metallic = 0;
    source.alphaMode = "BLEND";
    source.doubleSided = false;
    auto m = ForwardPbrPass3D::buildMaterialUniform(source, QMatrix4x4(), false);
    m.flags[3] = batch.unlit ? 1.F : 0.F;
    s.appendDraw(gpuMesh, m, source, "", view, update, false, false);
    auto &draw = s.draws.back();
    draw.depth = batch.depth;
    draw.additive = batch.additive;
  }
  s.trimDynamicMeshes();

  ShadowPassPlanInput3D shadowPlanInput;
  shadowPlanInput.rhi = rhi;
  shadowPlanInput.environment = &env;
  shadowPlanInput.orderedEntities = &orderedEntities;
  shadowPlanInput.view = view;
  shadowPlanInput.projection = projection;
  shadowPlanInput.worldTransforms = &world;
  shadowPlanInput.updates = update;
  if (s.shadowPass.plan(shadowPlanInput, scene)) {
    s.forwardPass.invalidatePipelinesAndBindings();
  }

  QByteArray materials(static_cast<qsizetype>(s.draws.size()) *
                           static_cast<qsizetype>(s.materialStride),
                       0);
  for (const auto &draw : s.draws) {
    std::memcpy(materials.data() + static_cast<std::ptrdiff_t>(draw.uniform) *
                                       static_cast<std::ptrdiff_t>(
                                           s.materialStride),
                &draw.material, sizeof(MaterialUniform3D));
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

  ShadowPassExecuteInput3D shadowExecInput;
  shadowExecInput.rhi = rhi;
  shadowExecInput.cb = cb;
  shadowExecInput.materialBuffer = s.materialBuffer.get();
  shadowExecInput.materialStride = s.materialStride;
  shadowExecInput.textures = &s.textures;
  shadowExecInput.samplers = &s.samplers;
  shadowExecInput.draws = &s.draws;
  const auto shadowStats = s.shadowPass.execute(shadowExecInput, update);

  if (entityPickingEnabled_) {
    PrepassInput3D prepassInput;
    prepassInput.rhi = rhi;
    prepassInput.cb = cb;
    prepassInput.size = s.size;
    prepassInput.viewProjection = viewProjection;
    prepassInput.textures = &s.textures;
    prepassInput.samplers = &s.samplers;
    prepassInput.draws = &s.draws;
    prepassInput.entityIdTable = &s.entityIdTable;
    prepassInput.requestReadback = true;
    (void)s.prepass.execute(prepassInput, update);
  }

  const auto background = parseLinearColor(env.background);
  ForwardPbrPassInput3D forwardInput;
  forwardInput.rhi = rhi;
  forwardInput.cb = cb;
  forwardInput.size = s.size;
  forwardInput.backgroundColor =
      QColor::fromRgbF(background[0], background[1], background[2], 1);
  forwardInput.sceneBuffer = s.sceneBuffer.get();
  forwardInput.materialBuffer = s.materialBuffer.get();
  forwardInput.materialStride = s.materialStride;
  forwardInput.directionalDepth = s.shadowPass.directionalDepthTexture();
  forwardInput.pointDepth = s.shadowPass.pointDepthTexture();
  forwardInput.skyEnvironment = s.sky.environmentTexture();
  forwardInput.skySampler = s.sky.sampler();
  forwardInput.dfgTexture = s.dfg.get();
  forwardInput.clampSampler = s.clampSampler.get();
  forwardInput.shadowSampler = s.shadowSampler.get();
  forwardInput.textures = &s.textures;
  forwardInput.samplers = &s.samplers;
  forwardInput.draws = &s.draws;
  forwardInput.sky = &s.sky;
  forwardInput.effects = &s.effects;
  const auto forwardOutput = s.forwardPass.execute(forwardInput, update);

  auto *finalTex =
      s.post.renderTyped(rhi, cb, forwardOutput.hdrTexture, s.size, env);
  s.copyFinalAndHud(cb, output, finalTex);

  const auto postReport = s.post.reportTyped();
  const auto skyReport = s.sky.reportTyped();
  const std::size_t postPasses =
      postReport.active
          ? (4 + (postReport.bloom ? 13 : 0) + (postReport.vignette ? 1 : 0))
          : 0;
  const std::size_t sceneDrawCalls = s.draws.size() + s.effects.batches().size();
  const std::size_t fullscreenDrawCalls = postPasses + 3;
  const auto *cube = s.sky.cubeTexture();
  std::size_t skyTexBytes =
      cube ? std::size_t(cube->pixelSize().width()) *
                 cube->pixelSize().height() * 6 * 8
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
  setExtra("shadowTextureBytes", std::to_string(s.shadowPass.textureBytes()));
  setExtra("scenePipelineCount",
           std::to_string(forwardOutput.pipelineCount +
                          s.shadowPass.pipelineCount()));
  setExtra("sceneMeshCount", std::to_string(s.meshes.size()));
  setExtra("dynamicMeshAllocations", std::to_string(s.dynamicMeshAllocations));
  setExtra("sceneImageTextureCount", std::to_string(s.textures.size()));
  setExtra("camera", formatCameraJson(camera));
  setExtra("vertices", std::to_string(forwardOutput.triangles * 3));
  setExtra("triangles", std::to_string(forwardOutput.triangles));
  setExtra("particleBytes", std::to_string(s.effects.vertexBytes()));
  setExtra("decalDiagnostics", jsonStringArray(s.decals.diagnostics()));
  setExtra("meshBytes", std::to_string(s.meshBytes));
  setExtra("texturePixels", std::to_string(s.texturePixels));
  setExtra("imageGpuBytes", std::to_string(s.textureBytes));
  setExtra("imageGpuByteBudget", std::to_string(TextureByteBudget));
  setExtra("sceneTriangles", std::to_string(forwardOutput.triangles));
  setExtra("shadowTriangles", std::to_string(shadowStats.triangles));
  setExtra("sceneDrawCalls", std::to_string(sceneDrawCalls));
  setExtra("shadowDrawCalls", std::to_string(shadowStats.drawCalls));
  setExtra("fullscreenDrawCalls", std::to_string(fullscreenDrawCalls));
  setExtra("totalDrawCalls",
           std::to_string(sceneDrawCalls + shadowStats.drawCalls +
                          fullscreenDrawCalls));
  setExtra("totalTriangles",
           std::to_string(forwardOutput.triangles + shadowStats.triangles +
                          fullscreenDrawCalls));
  setExtra("geometryCountScope",
           jsonQuote("scene and shadow geometry; fullscreen adds postFX, sky, "
                     "final copy and HUD"));
  setExtra("shadowLayers", std::to_string(s.shadowPass.shadowLayerCount()));
  setExtra("lights", std::to_string(int(scene.ambientCount[3])));
  setExtra("width", std::to_string(s.size.width()));
  setExtra("height", std::to_string(s.size.height()));
  setExtra("pipeline", "\"linear-hdr-pbr\"");
  return report;
}

} // namespace nodetool::game
