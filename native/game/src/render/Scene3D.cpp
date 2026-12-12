#include "Scene3D.h"
#include "Decals3D.h"
#include "EditorOverlayPass3D.h"
#include "Effects3D.h"
#include "ForwardPbrPass3D.h"
#include "GtaoPass3D.h"
#include "PostFX3D.h"
#include "Prepass3D.h"
#include "ResourceUpdateBatchGuard.h"
#include "Scene3DPassTypes.h"
#include "SelectedModelNodes.h"
#include "ShadowPass3D.h"
#include "Sky3D.h"
#include "core/WorkerPool.h"
#include "presentation/AnimationSystem.h"
#include <QBuffer>
#include <QColor>
#include <QFile>
#include <QImageReader>
#include <QMatrix4x4>
#include <QQuaternion>
#include <QVector3D>
#include <algorithm>
#include <array>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstring>
#include <limits>
#include <list>
#include <numbers>
#include <qfloat16.h>
#include <set>
#include <span>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

namespace nodetool::game {
namespace {

static_assert(sizeof(Affine3x4) == 48);

constexpr std::size_t kInitialSkinPaletteBytes = 64ULL * 1024ULL;
constexpr std::size_t kMaxSkinPaletteBufferBytes = 16ULL * 1024ULL * 1024ULL;
constexpr std::size_t kNonSkinnedCursorSlot = std::numeric_limits<std::size_t>::max();
// SHA-256 of assets/native-dfg.rg16f. The provenance record
// assets/native-dfg.json carries the same digest; RenderTest checks that the
// two agree, so the renderer itself stays JSON-free.
constexpr std::string_view kDfgLutSha256 =
    "b41ba8e2bd29fa007dfbf034d4d58b853f378062183847846b1f6d228f2c7e79";

struct alignas(16) CopyUniform {
  SceneGpuMatrix3D correction;
  SceneVec4 parameters{};
};
static_assert(sizeof(CopyUniform) == 80);

std::uint32_t canonicalFloatBits(float value) {
  if (value == 0.0F) {
    return 0U;
  }
  return std::bit_cast<std::uint32_t>(value);
}

// Forward-instancing compatibility. Shadow participation (`cast`) is not part
// of it: casters are packed first inside a batch and the shadow pass draws
// only that leading range.
bool sameMaterialVec4(const SceneVec4 &a, const SceneVec4 &b) {
  for (std::size_t i = 0; i < 4; ++i) {
    if (canonicalFloatBits(a[i]) != canonicalFloatBits(b[i])) {
      return false;
    }
  }
  return true;
}

bool sameSampler(const ModelSampler &a, const ModelSampler &b) {
  return makeSceneSamplerKey(a) == makeSceneSamplerKey(b);
}

bool instancingCompatible(const SceneDraw3D &a, const SceneDraw3D &b) {
  return a.mesh == b.mesh && a.mirrored == b.mirrored && a.depthWrite == b.depthWrite &&
         a.additive == b.additive && sameMaterialVec4(a.material.baseColor, b.material.baseColor) &&
         sameMaterialVec4(a.material.emissiveNormal, b.material.emissiveNormal) &&
         sameMaterialVec4(a.material.surface, b.material.surface) &&
         sameMaterialVec4(a.material.flags, b.material.flags) &&
         sameMaterialVec4(a.material.sampling, b.material.sampling) &&
         a.baseTexture == b.baseTexture && a.normalTexture == b.normalTexture &&
         a.metallicRoughnessTexture == b.metallicRoughnessTexture &&
         sameSampler(a.baseSampler, b.baseSampler) &&
         sameSampler(a.normalSampler, b.normalSampler) &&
         sameSampler(a.metallicRoughnessSampler, b.metallicRoughnessSampler);
}

constexpr std::uint64_t kFnvOffsetBasis = 14695981039346656037ULL;
constexpr std::uint64_t kFnvPrime = 1099511628211ULL;

void hashMixU64(std::uint64_t &hash, std::uint64_t value) {
  hash ^= value;
  hash *= kFnvPrime;
}

void hashMixString(std::uint64_t &hash, std::string_view text) {
  hashMixU64(hash, text.size());
  for (const unsigned char ch : text) {
    hash ^= static_cast<std::uint64_t>(ch);
    hash *= kFnvPrime;
  }
}

// Hash of exactly the fields instancingCompatible() compares.
std::uint64_t instancingHash(const SceneDraw3D &draw) {
  std::uint64_t hash = kFnvOffsetBasis;
  hashMixU64(hash, reinterpret_cast<std::uintptr_t>(draw.mesh));
  hashMixU64(hash, (draw.mirrored ? 1U : 0U) | (draw.depthWrite ? 2U : 0U) |
                       (draw.additive ? 4U : 0U));
  for (const auto *vec : {&draw.material.baseColor, &draw.material.emissiveNormal,
                          &draw.material.surface, &draw.material.flags, &draw.material.sampling}) {
    for (const float value : *vec) {
      hashMixU64(hash, canonicalFloatBits(value));
    }
  }
  hashMixU64(hash, reinterpret_cast<std::uintptr_t>(draw.baseTexture));
  hashMixU64(hash, reinterpret_cast<std::uintptr_t>(draw.normalTexture));
  hashMixU64(hash, reinterpret_cast<std::uintptr_t>(draw.metallicRoughnessTexture));
  for (const auto *sampler :
       {&draw.baseSampler, &draw.normalSampler, &draw.metallicRoughnessSampler}) {
    const auto [s, t, mag, min] = makeSceneSamplerKey(*sampler);
    hashMixU64(hash, (std::uint64_t(std::uint16_t(s)) << 48) |
                         (std::uint64_t(std::uint16_t(t)) << 32) |
                         (std::uint64_t(std::uint16_t(mag)) << 16) | std::uint16_t(min));
  }
  return hash;
}

QVector3D vector(const std::array<double, 3> &value) {
  return {static_cast<float>(value[0]), static_cast<float>(value[1]), static_cast<float>(value[2])};
}

QMatrix4x4 matrix(const schema::NativeGameTransform &t) {
  QMatrix4x4 m;
  m.translate(vector(t.position));
  m.rotate(QQuaternion(static_cast<float>(t.rotation[3]), static_cast<float>(t.rotation[0]),
                       static_cast<float>(t.rotation[1]), static_cast<float>(t.rotation[2])));
  m.scale(vector(t.scale));
  return m;
}

QMatrix4x4 matrixFromAffine(const Affine3x4 &a) {
  return QMatrix4x4(a.m[0], a.m[1], a.m[2], a.m[3], a.m[4], a.m[5], a.m[6], a.m[7], a.m[8], a.m[9],
                    a.m[10], a.m[11], 0.0F, 0.0F, 0.0F, 1.0F);
}

std::vector<QMatrix4x4> computeRestWorldMatrices(const PreparedModel &model) {
  const std::size_t n = model.nodes.size();
  std::vector<int> parents(n, -1);
  for (std::size_t i = 0; i < n; ++i) {
    for (const int child : model.nodes[i].children) {
      if (child >= 0 && static_cast<std::size_t>(child) < n &&
          parents[static_cast<std::size_t>(child)] < 0) {
        parents[static_cast<std::size_t>(child)] = static_cast<int>(i);
      }
    }
  }
  std::vector<int> topo;
  topo.reserve(n);
  for (std::size_t i = 0; i < n; ++i) {
    if (parents[i] < 0) {
      topo.push_back(static_cast<int>(i));
    }
  }
  for (std::size_t q = 0; q < topo.size(); ++q) {
    const int idx = topo[q];
    for (const int child : model.nodes[static_cast<std::size_t>(idx)].children) {
      if (child >= 0 && static_cast<std::size_t>(child) < n &&
          parents[static_cast<std::size_t>(child)] == idx) {
        topo.push_back(child);
      }
    }
  }
  std::vector<Affine3x4> world(n, affineIdentity());
  for (const int idx : topo) {
    const auto i = static_cast<std::size_t>(idx);
    const Affine3x4 local = affineFromMatrix4(model.nodes[i].local);
    const int parent = parents[i];
    world[i] = parent < 0 ? local : multiplyAffine(world[static_cast<std::size_t>(parent)], local);
  }
  std::vector<QMatrix4x4> out(n);
  for (std::size_t i = 0; i < n; ++i) {
    out[i] = matrixFromAffine(world[i]);
  }
  return out;
}

SceneVertex3D skinVertexCpuFallback(const ModelVertex &v, std::span<const Affine3x4> palette) {
  std::array<float, 4> weights{};
  float weightSum = 0.0F;
  for (int j = 0; j < 4; ++j) {
    const float w = (std::isfinite(v.weights[j]) && v.weights[j] > 0.0F) ? v.weights[j] : 0.0F;
    weights[j] = w;
    weightSum += w;
  }
  QVector3D position(v.position[0], v.position[1], v.position[2]);
  QVector3D normal(v.normal[0], v.normal[1], v.normal[2]);
  if (!palette.empty()) {
    std::array<float, 12> blended{};
    if (weightSum > 1e-6F) {
      const std::size_t maxJoint = palette.size() - 1;
      for (int j = 0; j < 4; ++j) {
        const float w = weights[j] / weightSum;
        if (w <= 0.0F) {
          continue;
        }
        const auto &jm = palette[std::min<std::size_t>(v.joints[j], maxJoint)].m;
        for (std::size_t k = 0; k < 12; ++k) {
          blended[k] += jm[k] * w;
        }
      }
    } else {
      blended = palette[0].m;
    }
    const float px = v.position[0];
    const float py = v.position[1];
    const float pz = v.position[2];
    position = QVector3D(blended[0] * px + blended[1] * py + blended[2] * pz + blended[3],
                         blended[4] * px + blended[5] * py + blended[6] * pz + blended[7],
                         blended[8] * px + blended[9] * py + blended[10] * pz + blended[11]);
    const QVector3D c0(blended[0], blended[4], blended[8]);
    const QVector3D c1(blended[1], blended[5], blended[9]);
    const QVector3D c2(blended[2], blended[6], blended[10]);
    const QVector3D cof0 = QVector3D::crossProduct(c1, c2);
    const QVector3D cof1 = QVector3D::crossProduct(c2, c0);
    const QVector3D cof2 = QVector3D::crossProduct(c0, c1);
    const float det = QVector3D::dotProduct(c0, cof0);
    QVector3D n = cof0 * v.normal[0] + cof1 * v.normal[1] + cof2 * v.normal[2];
    if (det < 0.0F) {
      n = -n;
    }
    if (n.lengthSquared() > 1e-20F) {
      normal = n.normalized();
    } else {
      QVector3D fallbackN = c0 * v.normal[0] + c1 * v.normal[1] + c2 * v.normal[2];
      if (fallbackN.lengthSquared() > 1e-20F) {
        normal = fallbackN.normalized();
      }
    }
  }
  return {position.x(), position.y(), position.z(), normal.x(), normal.y(), normal.z(),
          v.uv[0],      v.uv[1],      v.color[0],   v.color[1], v.color[2], v.color[3]};
}

void hashMixDouble(std::uint64_t &hash, double value) {
  const double canonical = (value == 0.0) ? 0.0 : value;
  hashMixU64(hash, std::bit_cast<std::uint64_t>(canonical));
}

void hashMixTransform(std::uint64_t &hash, const schema::NativeGameTransform &t) {
  for (const double v : t.position) {
    hashMixDouble(hash, v);
  }
  for (const double v : t.rotation) {
    hashMixDouble(hash, v);
  }
  for (const double v : t.scale) {
    hashMixDouble(hash, v);
  }
}

struct FramePickSignature {
  QSize viewportSize;
  std::string documentId;
  std::int64_t documentRevision = 0;
  std::string sceneId;
  std::int64_t generation = 0;
  std::int64_t tick = 0;
  std::size_t entityCount = 0;
  std::size_t worldTransformCount = 0;
  const SceneModels3D *modelsPtr = nullptr;
  const RenderImages *imagesPtr = nullptr;
  std::uint64_t resourceGeneration = 0;
  std::uint64_t cameraHash = 0;
  std::uint64_t sceneHash = 0;

  bool operator==(const FramePickSignature &) const = default;
};

FramePickSignature computeFramePickSignature(const schema::NativeGame3dDocument &document,
                                             const schema::NativeFrame3D &frame,
                                             const schema::NativeGameFixedCamera &camera,
                                             const SceneModels3D *modelsPtr,
                                             const RenderImages *imagesPtr, QSize viewportSize,
                                             std::uint64_t resourceGeneration) {
  FramePickSignature sig;
  sig.viewportSize = viewportSize;
  sig.documentId = document.id;
  sig.documentRevision = document.revision;
  sig.sceneId = frame.sceneId;
  sig.generation = frame.generation;
  sig.tick = frame.tick;
  sig.entityCount = frame.entities.size();
  sig.worldTransformCount = frame.worldTransforms.size();
  sig.modelsPtr = modelsPtr;
  sig.imagesPtr = imagesPtr;
  sig.resourceGeneration = resourceGeneration;

  std::uint64_t camHash = kFnvOffsetBasis;
  for (const double v : camera.position) {
    hashMixDouble(camHash, v);
  }
  for (const double v : camera.target) {
    hashMixDouble(camHash, v);
  }
  hashMixU64(camHash, camera.up.has_value() ? 1ULL : 0ULL);
  if (camera.up.has_value()) {
    for (const double v : *camera.up) {
      hashMixDouble(camHash, v);
    }
  }
  hashMixDouble(camHash, camera.fov);
  hashMixDouble(camHash, camera.near.value_or(.05));
  hashMixDouble(camHash, camera.far.value_or(10000.0));
  sig.cameraHash = camHash;

  std::uint64_t hash = kFnvOffsetBasis;
  for (const auto &entity : frame.entities) {
    hashMixString(hash, entity.id);
    hashMixU64(hash, entity.parentId.has_value() ? 1ULL : 0ULL);
    if (entity.parentId.has_value()) {
      hashMixString(hash, *entity.parentId);
    }
    hashMixTransform(hash, entity.transform);
    hashMixU64(hash, entity.visual.has_value() ? (entity.visual->index() + 1ULL) : 0ULL);
    if (entity.visual.has_value()) {
      if (const auto *prim = std::get_if<schema::NativeGameVisualPrimitive>(&*entity.visual)) {
        hashMixU64(hash, static_cast<std::uint64_t>(prim->shape));
        for (const double v : prim->size) {
          hashMixDouble(hash, v);
        }
        for (const double v : prim->color) {
          hashMixDouble(hash, v);
        }
      } else if (const auto *vis =
                     std::get_if<schema::NativeFrameEntity3DVisualModel>(&*entity.visual)) {
        hashMixString(hash, vis->assetId);
        hashMixU64(hash, static_cast<std::uint64_t>(vis->animation.value_or(0)));
        hashMixDouble(hash, vis->animationTime.value_or(static_cast<double>(frame.tick) / 60.0));
        hashMixU64(hash, vis->animationLoop.value_or(true) ? 1ULL : 0ULL);
        hashMixU64(hash, vis->cameraRelative.value_or(false) ? 1ULL : 0ULL);
      }
    }
  }
  for (const auto &[id, tf] : frame.worldTransforms) {
    hashMixString(hash, id);
    hashMixTransform(hash, tf);
  }
  for (const auto &[id, order] : frame.authoredOrder) {
    hashMixString(hash, id);
    hashMixU64(hash, static_cast<std::uint64_t>(order));
  }
  sig.sceneHash = hash;
  return sig;
}

QImage decodeImage(const ModelImage &source) {
  QByteArray bytes(reinterpret_cast<const char *>(source.bytes.data()),
                   qsizetype(source.bytes.size()));
  QBuffer buffer(&bytes);
  buffer.open(QIODevice::ReadOnly);
  QImageReader reader(&buffer);
  const auto dimensions = reader.size();
  if (!dimensions.isValid() || dimensions.width() > 8192 || dimensions.height() > 8192 ||
      qint64(dimensions.width()) * dimensions.height() > 16'777'216) {
    throw Error("resource_limit", "Scene image exceeds decoded pixel budget");
  }
  const auto image = reader.read();
  if (image.isNull() || image.size() != dimensions) {
    throw Error("asset", "Scene image decode failed");
  }
  return image.convertToFormat(QImage::Format_RGBA8888);
}

schema::NativeGameFixedCamera resolveCamera3D(const schema::NativeGame3dDocument &document,
                                              const schema::NativeFrame3D &frame) {
  if (!frame.omittedFields_.test(17)) {
    if (const auto *fc = std::get_if<schema::NativeGameFixedCamera>(&frame.camera)) {
      if (!fc->omittedFields_.all() || fc->up.has_value() || fc->near.has_value() ||
          fc->far.has_value()) {
        return *fc;
      }
    }
  }
  if (document.camera.has_value()) {
    if (const auto *fc = std::get_if<schema::NativeGameFixedCamera>(&*document.camera)) {
      return *fc;
    }
    if (const auto *fp = std::get_if<schema::NativeGameFirstPersonCamera>(&*document.camera)) {
      schema::NativeGameFixedCamera fallback;
      fallback.fov = fp->fov;
      fallback.near = fp->near;
      fallback.far = fp->far;
      return fallback;
    }
  }
  return {};
}

struct PreparedCamera3D {
  schema::NativeGameFixedCamera camera;
  QVector3D eye;
  QVector3D destination;
  QVector3D up;
  float near = 0.05F;
  float far = 10000.0F;
  QMatrix4x4 view;
  QMatrix4x4 projection;
  QMatrix4x4 projectionView;
  QMatrix4x4 viewProjection;
};

PreparedCamera3D prepareCamera3D(const QRhi *rhi, QSize viewportSize,
                                 const schema::NativeGame3dDocument &document,
                                 const schema::NativeFrame3D &frame) {
  PreparedCamera3D out;
  out.camera = resolveCamera3D(document, frame);
  out.eye = vector(out.camera.position);
  out.destination = vector(out.camera.target);
  out.up = out.camera.up.has_value() ? vector(*out.camera.up) : QVector3D(0, 1, 0);
  out.near = static_cast<float>(out.camera.near.value_or(.05));
  out.far = static_cast<float>(out.camera.far.value_or(10000.0));
  out.view.lookAt(out.eye, out.destination, out.up);
  out.projection.perspective(static_cast<float>(out.camera.fov),
                             float(viewportSize.width()) / std::max(1, viewportSize.height()),
                             out.near, out.far);
  out.projectionView = out.projection * out.view;
  out.viewProjection = rhi->clipSpaceCorrMatrix() * out.projectionView;
  return out;
}

std::optional<std::string> readEntityIdFromReadback(const QRhiReadbackResult &rb, bool yUp,
                                                    const std::vector<std::string> &entityIdTable,
                                                    int pixelX, int pixelY, bool singlePixel) {
  if (rb.data.isEmpty()) {
    return std::nullopt;
  }
  const std::size_t totalBytes = static_cast<std::size_t>(rb.data.size());
  std::uint32_t index = 0;
  if (singlePixel && rb.pixelSize == QSize(1, 1)) {
    if (totalBytes < sizeof(std::uint32_t)) {
      return std::nullopt;
    }
    std::memcpy(&index, rb.data.constData(), sizeof(std::uint32_t));
  } else {
    const int width = rb.pixelSize.width();
    const int height = rb.pixelSize.height();
    if (width <= 0 || height <= 0 || pixelX < 0 || pixelY < 0 || pixelX >= width ||
        pixelY >= height) {
      return std::nullopt;
    }
    const int texY = yUp ? (height - 1 - pixelY) : pixelY;
    const std::size_t rowBytes = totalBytes / static_cast<std::size_t>(height);
    const std::size_t offset = static_cast<std::size_t>(texY) * rowBytes +
                               static_cast<std::size_t>(pixelX) * sizeof(std::uint32_t);
    if (offset + sizeof(std::uint32_t) > totalBytes) {
      return std::nullopt;
    }
    std::memcpy(&index, rb.data.constData() + offset, sizeof(std::uint32_t));
  }
  if (index == 0 || index >= entityIdTable.size()) {
    return std::nullopt;
  }
  return entityIdTable[index];
}

void pushTriangle(std::vector<SceneVertex3D> &vertices, QVector3D a, QVector3D b, QVector3D c) {
  const auto n = QVector3D::normal(b - a, c - a);
  vertices.push_back({a.x(), a.y(), a.z(), n.x(), n.y(), n.z(), 0, 0});
  vertices.push_back({b.x(), b.y(), b.z(), n.x(), n.y(), n.z(), 0, 0});
  vertices.push_back({c.x(), c.y(), c.z(), n.x(), n.y(), n.z(), 0, 0});
}

const char *primitiveMeshKey(schema::NativeGameVisualPrimitiveShape shape) {
  switch (shape) {
  case schema::NativeGameVisualPrimitiveShape::Box:
    return "primitive:box";
  case schema::NativeGameVisualPrimitiveShape::Sphere:
    return "primitive:sphere";
  case schema::NativeGameVisualPrimitiveShape::Capsule:
    return "primitive:capsule";
  }
  return "primitive:sphere";
}

std::vector<SceneVertex3D> buildPrimitiveMesh(schema::NativeGameVisualPrimitiveShape shape) {
  std::vector<SceneVertex3D> result;
  if (shape == schema::NativeGameVisualPrimitiveShape::Box) {
    result.reserve(36);
    const std::array<QVector3D, 8> p = {
        QVector3D(-.5F, -.5F, -.5F), {.5F, -.5F, -.5F}, {.5F, .5F, -.5F}, {-.5F, .5F, -.5F},
        {-.5F, -.5F, .5F},           {.5F, -.5F, .5F},  {.5F, .5F, .5F},  {-.5F, .5F, .5F}};
    constexpr std::array<int, 36> index = {0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
                                           3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5};
    for (std::size_t i = 0; i < index.size(); i += 3) {
      pushTriangle(result, p[index[i]], p[index[i + 1]], p[index[i + 2]]);
    }
  } else {
    constexpr int rings = 16;
    constexpr int segments = 24;
    result.reserve(std::size_t(rings) * segments * 6);
    const bool capsule = shape == schema::NativeGameVisualPrimitiveShape::Capsule;
    const auto point = [capsule](int ring, int segment) {
      const float latitude =
          -std::numbers::pi_v<float> / 2 + std::numbers::pi_v<float> * ring / rings;
      const float longitude = 2 * std::numbers::pi_v<float> * segment / segments;
      float y = .5F * std::sin(latitude);
      if (capsule) {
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

struct MeshBounds3D {
  QVector3D minimum;
  QVector3D maximum;
};

MeshBounds3D computeMeshBounds(std::span<const SceneVertex3D> vertices) {
  if (vertices.empty()) {
    return {};
  }
  float minX = vertices.front().x, minY = vertices.front().y, minZ = vertices.front().z;
  float maxX = minX, maxY = minY, maxZ = minZ;
  for (const auto &v : vertices) {
    minX = std::min(minX, v.x);
    minY = std::min(minY, v.y);
    minZ = std::min(minZ, v.z);
    maxX = std::max(maxX, v.x);
    maxY = std::max(maxY, v.y);
    maxZ = std::max(maxZ, v.z);
  }
  return {{minX, minY, minZ}, {maxX, maxY, maxZ}};
}

void setMeshBounds(SceneMesh3D &mesh, const MeshBounds3D &bounds) {
  mesh.boundsMin = bounds.minimum;
  mesh.boundsMax = bounds.maximum;
  mesh.center = (bounds.minimum + bounds.maximum) / 2;
}

void setMeshBounds(SceneMesh3D &mesh, std::span<const SceneVertex3D> vertices) {
  setMeshBounds(mesh, computeMeshBounds(vertices));
}

MeshBounds3D transformBounds(const MeshBounds3D &box, const QMatrix4x4 &m) {
  MeshBounds3D result;
  for (int corner = 0; corner < 8; ++corner) {
    const QVector3D p = m.map(QVector3D(corner & 1 ? box.maximum.x() : box.minimum.x(),
                                        corner & 2 ? box.maximum.y() : box.minimum.y(),
                                        corner & 4 ? box.maximum.z() : box.minimum.z()));
    if (corner == 0) {
      result = {p, p};
      continue;
    }
    for (int axis = 0; axis < 3; ++axis) {
      result.minimum[axis] = std::min(result.minimum[axis], p[axis]);
      result.maximum[axis] = std::max(result.maximum[axis], p[axis]);
    }
  }
  return result;
}

MeshBounds3D unionBounds(const MeshBounds3D &a, const MeshBounds3D &b) {
  MeshBounds3D result;
  for (int axis = 0; axis < 3; ++axis) {
    result.minimum[axis] = std::min(a.minimum[axis], b.minimum[axis]);
    result.maximum[axis] = std::max(a.maximum[axis], b.maximum[axis]);
  }
  return result;
}

// Keeps reusable scratch bounded after an unusually large frame.
template <class T> void shrinkScratch(std::vector<T> &scratch, std::size_t maxRetained) {
  if (scratch.capacity() > maxRetained) {
    std::vector<T>().swap(scratch);
  }
}

// Immutable per-asset metadata derived once from a PreparedModel and kept
// until prepared models change (R1-9, R1-18).
struct ModelMaterialMeta {
  ModelMaterial source;
  std::array<int, 3> image{-1, -1, -1};
  std::array<std::string, 3> key{"white", "normal", "white"};
  std::array<bool, 3> resolved{false, false, false};
};
struct ModelPrimitiveMeta {
  std::string meshKey;
  std::string skinnedKey;
  std::uint32_t material = 0;
  MeshBounds3D bounds;
};
struct ModelNodeMeta {
  std::uint32_t node = 0;
  int mesh = -1;
  // Index into ModelMeta::skins, or -1 when the node has no valid skin.
  int skinSlot = -1;
  std::uint32_t firstPrimitive = 0;
  std::uint32_t primitiveCount = 0;
};
struct ModelMeta {
  const PreparedModel *model = nullptr;
  // Selected nodes with a mesh, in node-index order.
  std::vector<ModelNodeMeta> drawNodes;
  // Valid skins referenced by drawNodes, in first-use order.
  std::vector<std::size_t> skins;
  std::vector<ModelPrimitiveMeta> primitives;
  // One entry per model material plus a trailing default material.
  std::vector<ModelMaterialMeta> materials;
  std::vector<QMatrix4x4> restWorlds;
  // Rest-pose bounds of every drawn primitive in model space; valid only
  // when no drawn node is skinned.
  MeshBounds3D restBounds;
  bool restBoundsValid = false;
};

struct WorldOrderScratch3D {
  std::vector<QMatrix4x4> matrices;
  std::vector<std::uint8_t> resolved;
  std::vector<std::size_t> chain;
  std::unordered_map<std::string_view, std::size_t> indexById;
  std::vector<std::pair<std::uint64_t, const schema::NativeFrameEntity3D *>> order;
};

void resolveWorldTransformsAndOrder(
    const schema::NativeFrame3D &frame, DecalTransforms3D &world,
    std::vector<const schema::NativeFrameEntity3D *> &orderedEntities,
    WorldOrderScratch3D &scratch) {
  world.clear();
  const std::size_t entityCount = frame.entities.size();
  scratch.matrices.resize(entityCount);
  scratch.resolved.assign(entityCount, 0);
  bool needsParentResolution = false;

  for (std::size_t i = 0; i < entityCount; ++i) {
    const auto &entity = frame.entities[i];
    const auto committed = frame.worldTransforms.find(entity.id);
    if (committed != frame.worldTransforms.end()) {
      scratch.matrices[i] = matrix(committed->second);
      scratch.resolved[i] = 1;
    } else {
      scratch.matrices[i] = matrix(entity.transform);
      if (!entity.parentId.has_value()) {
        scratch.resolved[i] = 1;
      } else {
        needsParentResolution = true;
      }
    }
  }

  // Committed world poses are authoritative. Authored editor previews may
  // still contain local parents; resolve each ancestor once, without recursion.
  if (needsParentResolution) {
    scratch.indexById.clear();
    scratch.indexById.reserve(entityCount);
    for (std::size_t i = 0; i < entityCount; ++i) {
      scratch.indexById.emplace(frame.entities[i].id, i);
    }
    for (std::size_t i = 0; i < entityCount; ++i) {
      if (scratch.resolved[i]) {
        continue;
      }
      scratch.chain.clear();
      std::size_t cursorIdx = i;
      while (!scratch.resolved[cursorIdx]) {
        const auto &cursor = frame.entities[cursorIdx];
        if (!cursor.parentId.has_value()) {
          scratch.resolved[cursorIdx] = 1;
          break;
        }
        if (scratch.chain.size() >= entityCount) {
          throw Error("render", "Scene visual parent cycle");
        }
        scratch.chain.push_back(cursorIdx);
        const auto found = scratch.indexById.find(*cursor.parentId);
        if (found == scratch.indexById.end()) {
          throw Error("render", "Scene visual parent unavailable");
        }
        cursorIdx = found->second;
      }
      QMatrix4x4 composed = scratch.matrices[cursorIdx];
      for (auto it = scratch.chain.rbegin(); it != scratch.chain.rend(); ++it) {
        composed *= scratch.matrices[*it];
        scratch.matrices[*it] = composed;
        scratch.resolved[*it] = 1;
      }
    }
  }

  for (std::size_t i = 0; i < entityCount; ++i) {
    world.emplace(frame.entities[i].id, scratch.matrices[i]);
  }

  scratch.order.clear();
  scratch.order.reserve(entityCount);
  bool alreadySorted = true;
  std::uint64_t previousRank = 0;
  for (std::size_t i = 0; i < entityCount; ++i) {
    const auto &entity = frame.entities[i];
    const auto it = frame.authoredOrder.find(entity.id);
    const std::uint64_t rank = (it != frame.authoredOrder.end() && it->second >= 0)
                                   ? static_cast<std::uint64_t>(it->second)
                                   : std::uint64_t(-1);
    if (i > 0 && rank < previousRank) {
      alreadySorted = false;
    }
    previousRank = rank;
    scratch.order.emplace_back(rank, &entity);
  }
  if (!alreadySorted) {
    std::stable_sort(scratch.order.begin(), scratch.order.end(),
                     [](const auto &a, const auto &b) { return a.first < b.first; });
  }
  orderedEntities.clear();
  orderedEntities.reserve(entityCount);
  for (const auto &entry : scratch.order) {
    orderedEntities.push_back(entry.second);
  }
}

} // namespace

struct Scene3D::PendingPickHolder {
  static constexpr std::size_t kMaxPendingPickReadbacks = 16;
  static constexpr std::size_t kMaxInFlightPickReadbacks = 64;

  struct Entry {
    QRhi *rhi = nullptr;
    QRhiReadbackResult result;
    bool yUp = false;
    bool singlePixel = false;
    int pixelX = 0;
    int pixelY = 0;
    // Shared immutable entity-ID table snapshot across picks of the same frame.
    std::shared_ptr<const std::vector<std::string>> entityIdTable;
    std::function<void(std::optional<std::string>)> onResult;
    // Logical cancellation (result delivered or cancelled by reset/suspend).
    bool cancelled = false;
    // Physical QRhi completion (safe to destroy QRhiReadbackResult storage).
    bool qrhiCompleted = false;
  };

  // Shared ownership is required so QRhiReadbackResult::completed callbacks
  // capture a weak_ptr to their entry while the holder keeps QRhiReadbackResult
  // alive until physical GPU completion even after logical cancellation.
  std::vector<std::shared_ptr<Entry>> inFlight;

  PendingPickHolder() = default;
  PendingPickHolder(const PendingPickHolder &) = delete;
  PendingPickHolder &operator=(const PendingPickHolder &) = delete;
  PendingPickHolder(PendingPickHolder &&) = delete;
  PendingPickHolder &operator=(PendingPickHolder &&) = delete;

  void flushIdleDevices() noexcept {
    std::vector<QRhi *> devicesToFlush;
    for (const auto &entry : inFlight) {
      if (!entry || entry->qrhiCompleted || !entry->rhi || entry->rhi->isRecordingFrame()) {
        continue;
      }
      if (std::find(devicesToFlush.begin(), devicesToFlush.end(), entry->rhi) ==
          devicesToFlush.end()) {
        devicesToFlush.push_back(entry->rhi);
      }
    }
    for (QRhi *device : devicesToFlush) {
      device->finish();
    }
  }

  // Moves active callbacks into a separate delivery vector before invoking them
  // so reentrant requestPickInFrame() calls inside a callback cannot invalidate
  // iteration over inFlight.
  void deliverCancelledCallbacks(const char *contextLabel) noexcept {
    std::vector<std::function<void(std::optional<std::string>)>> callbacks;
    callbacks.reserve(inFlight.size());
    for (auto &entry : inFlight) {
      if (entry && !entry->cancelled) {
        entry->cancelled = true;
        if (entry->onResult) {
          callbacks.push_back(std::move(entry->onResult));
        }
      }
    }
    for (auto &callback : callbacks) {
      try {
        callback(std::nullopt);
      } catch (...) {
        std::fprintf(stderr, "Scene3D: suppressed exception in %s callback\n", contextLabel);
      }
    }
  }

  ~PendingPickHolder() {
    flushIdleDevices();
    deliverCancelledCallbacks("pick teardown");
  }
};

struct Scene3D::State {
  RenderProfile profile = makeRenderProfile(RenderProfilePreset::DesktopHigh);
  QRhi *rhi = nullptr;
  QSize size;
  QSize renderSize;
  int outputSamples = 0;
  std::unique_ptr<QRhiBuffer> sceneBuffer;
  std::unique_ptr<QRhiBuffer> materialBuffer;
  std::unique_ptr<QRhiBuffer> copyBuffer;
  std::unique_ptr<QRhiBuffer> skinPaletteBuffer;
  std::unique_ptr<QRhiBuffer> instanceBuffer;
  int materialStride = 0;
  std::size_t skinPaletteCapacity = 0;
  std::size_t skinPaletteUsedBytes = 0;
  std::size_t instanceBufferCapacity = 0;
  std::size_t instanceBufferUsedBytes = 0;
  std::size_t lastSkinnedDrawCount = 0;
  std::size_t lastSkinnedSkeletonCount = 0;
  std::size_t lastInstancedEntityCount = 0;
  std::unique_ptr<QRhiTexture> dfg;
  std::unique_ptr<QRhiTexture> whiteAo;
  QRhiTexture::Format whiteAoFormat = QRhiTexture::R8;
  std::unique_ptr<QRhiTexture> hud;
  std::unique_ptr<QRhiSampler> clampSampler;
  std::unique_ptr<QRhiSampler> shadowSampler;
  // Immutable after initialize(): 8-bit sRGB channel to linear half float.
  std::array<qfloat16, 256> srgbToLinearHalf{};
  // Cached deserialized output shaders (device lifetime).
  QShader copyVertShader;
  QShader copyFragShader;
  QShader hudFragShader;

  std::map<std::string, SceneTextureEntry3D> textures;
  std::map<const ModelImage *, std::string> imageKeys;
  SceneSamplerCache3D samplers;
  std::map<std::string, SceneMesh3D> meshes;
  // Keys of dynamic meshes, least recently used first.
  std::list<std::string> dynamicLru;
  // Reused CPU conversion storage for dynamic vertices (decals, particles,
  // CPU-skinned fallback). Qt copies updateDynamicBuffer data before return.
  std::vector<SceneVertex3D> vertexScratch;
  // Device-lifetime layout SRB and owned compatible render-pass descriptor
  // shared by copyPipeline and hudPipeline (declared before pipelines for safe
  // reverse destruction so retained pipelines never reference an ephemeral
  // caller descriptor or rebuilt binding).
  std::unique_ptr<QRhiShaderResourceBindings> outputLayoutSrb;
  std::unique_ptr<QRhiShaderResourceBindings> copyBindings;
  std::unique_ptr<QRhiShaderResourceBindings> hudBindings;
  std::unique_ptr<QRhiRenderPassDescriptor> outputPassDescriptor;
  std::unique_ptr<QRhiGraphicsPipeline> copyPipeline;
  std::unique_ptr<QRhiGraphicsPipeline> hudPipeline;
  int outputPipelineSamples = 0;
  QVector<quint32> outputPassFormat;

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
  bool pendingProfileTrim = false;
  quint64 copiedTextureId = 0;
  quint64 boundHudTextureId = 0;
  std::optional<Hud3DFingerprint> hudFingerprint;
  bool hudVisible = false;

  ShadowPass3D shadowPass;
  Prepass3D prepass;
  GtaoPass3D gtaoPass;
  ForwardPbrPass3D forwardPass;
  quint64 lastGtaoTextureId = 0;
  PostFX3D post;
  Sky3D sky;
  quint64 skyTextureId = 0;
  Decals3D decals;
  Effects3D effects;
  EditorOverlayPass3D editorOverlayPass;

  struct DynamicCacheScope {
    std::string documentId;
    std::int64_t documentRevision = 0;
    std::string sceneId;
    std::int64_t generation = 0;
    bool operator==(const DynamicCacheScope &) const = default;
  };
  std::optional<DynamicCacheScope> dynamicCacheScope;

  std::vector<SceneDraw3D> draws;
  std::vector<SceneInstancedBatch3D> instancedBatches;
  std::vector<SceneInstanceData3D> instanceUploadScratch;
  struct InstancingGroup {
    std::uint32_t firstDraw = 0;
    std::uint32_t start = 0;
    std::uint32_t count = 0;
  };
  std::vector<std::pair<std::uint64_t, std::uint32_t>> instancingKeyScratch;
  std::vector<std::uint32_t> instancingMemberScratch;
  std::vector<InstancingGroup> instancingGroupScratch;
  std::vector<std::uint8_t> instancedEntitySeenScratch;
  // representativeScratch[i] is the draw whose material slot draw i uses.
  std::vector<std::uint32_t> representativeScratch;
  std::vector<std::byte> materialUploadScratch;
  std::vector<std::string> entityIdTable;
  // Shared immutable snapshot of entityIdTable reused across async pick
  // requests referencing the same prepared frame.
  std::shared_ptr<const std::vector<std::string>> entityIdTableSnapshot;
  WorldOrderScratch3D worldOrderScratch;
  // Deferred retirement for dynamic buffers replaced while a command buffer is
  // actively recording (cleared unconditionally at each new renderTyped/pickEntity
  // frame boundary so buffers are never pinned across frames).
  QRhiCommandBuffer *activeRecordingCb = nullptr;
  std::vector<std::unique_ptr<QRhiBuffer>> deferredRetiredBuffers;
  std::uint64_t resourceGeneration = 0;

  // Render-thread-only skeletal animation evaluation state (R13 GPU skinning).
  // animationPool is declared after workspaces and cursors so worker threads
  // join before any scratch or cursor storage is destroyed.
  std::vector<AnimationWorkspace> animationWorkspaces;
  // Persistent key-frame cursors per (entity, skin slot), bound to the model
  // they were advanced for and retired when unused (retireAnimationCursors).
  struct CursorKey {
    std::string entity;
    std::size_t slot = 0;
  };
  struct CursorKeyView {
    std::string_view entity;
    std::size_t slot = 0;
  };
  struct CursorKeyLess {
    using is_transparent = void;
    static std::pair<std::string_view, std::size_t> tie(const CursorKey &k) {
      return {k.entity, k.slot};
    }
    static std::pair<std::string_view, std::size_t> tie(const CursorKeyView &k) {
      return {k.entity, k.slot};
    }
    template <class A, class B> bool operator()(const A &a, const B &b) const {
      return tie(a) < tie(b);
    }
  };
  struct CursorEntry {
    AnimationCursorState state;
    const PreparedModel *model = nullptr;
    std::uint64_t lastUsedFrame = 0;
  };
  std::map<CursorKey, CursorEntry, CursorKeyLess> animationCursors;
  std::unordered_map<std::string, ModelMeta> modelMeta;
  // Frame-local draw preparation scratch (capacity retained across frames).
  struct SkinSlotInfo {
    std::size_t paletteOffset = 0;
    std::size_t jointCount = 0;
    quint32 gpuByteOffset = 0;
    bool gpuSkinned = false;
  };
  struct EntityPrep {
    ModelMeta *meta = nullptr;
    std::uint32_t firstSlot = 0;
    std::size_t animationIndex = 0;
    double animationTime = 0;
    bool animationLoop = true;
    bool culled = false;
  };
  struct PoseKey {
    const PreparedModel *model = nullptr;
    std::size_t skin = 0;
    std::size_t clip = 0;
    std::uint64_t timeBits = 0;
    bool loop = true;
    bool operator==(const PoseKey &) const = default;
  };
  struct PoseKeyHash {
    std::size_t operator()(const PoseKey &k) const noexcept {
      std::uint64_t hash = kFnvOffsetBasis;
      hashMixU64(hash, reinterpret_cast<std::uintptr_t>(k.model));
      hashMixU64(hash, k.skin);
      hashMixU64(hash, k.clip);
      hashMixU64(hash, k.timeBits);
      hashMixU64(hash, k.loop ? 1U : 0U);
      return static_cast<std::size_t>(hash);
    }
  };
  std::vector<EntityPrep> entityPrepScratch;
  std::vector<SkinSlotInfo> skinSlotScratch;
  // Per entity skin (EntityPrep::firstSlot + ModelNodeMeta::skinSlot) to an
  // index into skinSlotScratch; entities with identical pose inputs share it.
  std::vector<std::uint32_t> entitySlotScratch;
  std::unordered_map<PoseKey, std::uint32_t, PoseKeyHash> poseSlotScratch;
  std::size_t lastCulledEntityCount = 0;
  std::vector<AnimationEvalRequest> animationRequestsScratch;
  std::vector<Affine3x4> skinPaletteScratch;
  std::vector<std::uint8_t> skinPaletteUploadScratch;
  std::unique_ptr<WorkerPool> animationPool;

  struct LastRenderCache {
    QRhiCommandBuffer *cb = nullptr;
    std::optional<FramePickSignature> signature;
    QMatrix4x4 viewProjection;
    bool prepassReady = false;
    bool valid = false;
  };
  LastRenderCache lastRenderCache;

  static quint64 textureId(const QRhiTexture *tex) noexcept {
    return tex ? tex->globalResourceId() : 0;
  }

  void releaseRetiredResourcesForNewFrame(QRhiCommandBuffer *cb) {
    deferredRetiredBuffers.clear();
    activeRecordingCb = cb;
  }

  void releaseRetiredResourcesIfSafe(QRhiCommandBuffer *cb) {
    if (!rhi || !rhi->isRecordingFrame() || (cb != nullptr && activeRecordingCb != cb)) {
      deferredRetiredBuffers.clear();
      activeRecordingCb = cb;
    }
  }

  std::shared_ptr<const std::vector<std::string>> sharedEntityIdTable() {
    if (!entityIdTableSnapshot) {
      entityIdTableSnapshot = std::make_shared<std::vector<std::string>>(entityIdTable);
    }
    return entityIdTableSnapshot;
  }

  PrepassInput3D buildPrepassInput(QRhiCommandBuffer *cb, QSize passSize,
                                   const QMatrix4x4 &viewProjection, bool writeEntityIds,
                                   bool requestReadback) {
    PrepassInput3D input;
    input.rhi = rhi;
    input.cb = cb;
    input.size = passSize;
    input.viewProjection = viewProjection;
    input.skinPaletteBuffer = skinPaletteBuffer.get();
    input.textures = &textures;
    input.whiteTexture = textureFor("white");
    input.samplers = &samplers;
    input.draws = &draws;
    input.entityIdTable = &entityIdTable;
    input.requestReadback = requestReadback;
    input.writeEntityIds = writeEntityIds;
    if (!writeEntityIds) {
      input.materialBuffer = materialBuffer.get();
      input.materialStride = materialStride;
      input.instanceBuffer = instanceBuffer.get();
      input.instancedBatches = &instancedBatches;
    }
    return input;
  }

  static void ensure(std::unique_ptr<State> &state, QRhi *device, int sampleCount,
                     bool /*matchSampleCount*/, const RenderProfile &activeProfile,
                     std::uint64_t &recreateCount) {
    if (!device) {
      throw Error("render", "Scene3D requires a valid QRhi device");
    }
    if (state && state->rhi == device) {
      state->profile = activeProfile;
      return;
    }
    auto next = std::make_unique<State>();
    next->profile = activeProfile;
    next->initialize(device, sampleCount);
    state = std::move(next);
    ++recreateCount;
  }

  // Thread affinity: Qt RHI render thread only.
  // Scoped transactional owner of a QRhiResourceUpdateBatch for Scene3D.
  // Tracks every cache entry and uploaded flag staged into the batch and rolls
  // them back automatically if an exception or early exit occurs before a pass
  // submits the batch to QRhiCommandBuffer.
  class UploadTransaction {
  public:
    UploadTransaction(State &state, QRhiResourceUpdateBatch *batch)
        : state_(state), guard_(batch) {
      if (!guard_) {
        throw Error("render", "GPU resource update batch pool exhausted");
      }
    }
    ~UploadTransaction() {
      if (guard_.get() != nullptr) {
        rollback();
      }
    }
    UploadTransaction(const UploadTransaction &) = delete;
    UploadTransaction &operator=(const UploadTransaction &) = delete;

    [[nodiscard]] QRhiResourceUpdateBatch *batch() const noexcept { return guard_.get(); }
    [[nodiscard]] QRhiResourceUpdateBatch *&batchRef() noexcept { return guard_.ref(); }

    void markDefaultsUploaded() noexcept { stagedDefaults_ = true; }
    void markEffectsPrepared() noexcept { stagedEffects_ = true; }
    void markHudUploaded() noexcept { stagedHud_ = true; }
    void recordTexture(std::string id, std::size_t bytes, std::size_t pixels) {
      stagedTextures_.push_back({std::move(id), bytes, pixels});
    }
    void recordMesh(std::string key) { stagedMeshes_.push_back(std::move(key)); }
    void recordDynamicContent(std::string key) { stagedContent_.push_back(std::move(key)); }

    // Once a pass has consumed the batch, everything staged so far reached a
    // command buffer. Passes may later put a fresh batch into batchRef(); the
    // destructor releases such a leftover batch and rolls back only what was
    // staged after this point.
    void commitIfSubmitted() noexcept {
      if (guard_.get() == nullptr) {
        stagedDefaults_ = false;
        stagedEffects_ = false;
        stagedHud_ = false;
        stagedTextures_.clear();
        stagedMeshes_.clear();
        stagedContent_.clear();
      }
    }

  private:
    struct StagedTexture {
      std::string id;
      std::size_t bytes = 0;
      std::size_t pixels = 0;
    };

    void rollback() noexcept {
      // Return the unsubmitted batch to QRhi before destroying GPU textures or
      // buffers referenced by staged upload ops.
      guard_.reset();
      if (stagedDefaults_) {
        state_.defaultsUploaded = false;
      }
      if (stagedHud_) {
        state_.hudFingerprint.reset();
      }
      if (stagedEffects_) {
        try {
          state_.effects.prepareGeometryTyped(std::span<const schema::NativeGameParticleSample>{},
                                              ParticleCamera3D{});
        } catch (...) {
          // Empty-span geometry reset does not throw under valid state.
        }
      }
      for (const auto &entry : stagedTextures_) {
        if (auto it = state_.textures.find(entry.id); it != state_.textures.end()) {
          state_.textures.erase(it);
          state_.textureBytes -= entry.bytes;
          state_.texturePixels -= entry.pixels;
        }
      }
      for (const auto &key : stagedContent_) {
        if (auto it = state_.meshes.find(key); it != state_.meshes.end()) {
          it->second.contentSource.reset();
        }
      }
      for (const auto &key : stagedMeshes_) {
        if (auto it = state_.meshes.find(key); it != state_.meshes.end()) {
          state_.eraseMesh(it);
        }
      }
    }

    State &state_;
    ResourceUpdateBatchGuard guard_;
    bool stagedDefaults_ = false;
    bool stagedEffects_ = false;
    bool stagedHud_ = false;
    std::vector<StagedTexture> stagedTextures_;
    std::vector<std::string> stagedMeshes_;
    std::vector<std::string> stagedContent_;
  };

  void texture(const std::string &id, const QImage &source, bool srgb, UploadTransaction &tx) {
    if (textures.contains(id)) {
      return;
    }
    const auto pixels = std::size_t(source.width()) * std::size_t(source.height());
    if (source.isNull() || textures.size() >= 512 ||
        texturePixels + pixels > profile.maxTexturePixels) {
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
    if (bytes > profile.maxTextureBytes || textureBytes > profile.maxTextureBytes - bytes) {
      throw Error("resource_limit", "Scene GPU image byte budget exceeded");
    }
    SceneTextureEntry3D target;
    target.bytes = bytes;
    target.pixels = pixels;
    const bool hasMips = image.width() > 1 || image.height() > 1;
    const QRhiTexture::Flags flags =
        hasMips ? (QRhiTexture::MipMapped | QRhiTexture::UsedWithGenerateMips)
                : QRhiTexture::Flags{};
    target.value.reset(
        rhi->newTexture(srgb ? QRhiTexture::RGBA16F : QRhiTexture::RGBA8, source.size(), 1, flags));
    if (!target.value->create()) {
      throw Error("render", "Scene material texture allocation failed");
    }
    tx.recordTexture(id, bytes, pixels);
    auto *update = tx.batch();
    if (srgb) {
      QByteArray decoded(qsizetype(pixels * 8), 0);
      const auto &lookup = srgbToLinearHalf;
      for (int y = 0; y < image.height(); ++y) {
        const auto *row = image.constScanLine(y);
        for (int x = 0; x < image.width(); ++x) {
          const auto px = static_cast<std::size_t>(x);
          const std::array<qfloat16, 4> pixel = {lookup[row[px * 4]], lookup[row[px * 4 + 1]],
                                                 lookup[row[px * 4 + 2]],
                                                 qfloat16(float(row[px * 4 + 3]) / 255)};
          std::memcpy(
              decoded.data() +
                  (static_cast<std::size_t>(y) * static_cast<std::size_t>(image.width()) + px) * 8,
              pixel.data(), 8);
        }
      }
      update->uploadTexture(target.value.get(),
                            QRhiTextureUploadDescription({QRhiTextureUploadEntry(
                                0, 0, QRhiTextureSubresourceUploadDescription(decoded))}));
    } else {
      update->uploadTexture(target.value.get(), image);
    }
    if (hasMips) {
      update->generateMips(target.value.get());
    }
    textures.emplace(id, std::move(target));
    textureBytes += bytes;
    texturePixels += pixels;
  }

  void eraseMesh(std::map<std::string, SceneMesh3D>::iterator entry) {
    meshBytes -= entry->second.bytes;
    if (entry->second.dynamic) {
      dynamicMeshBytes -= entry->second.bytes;
      --dynamicMeshCount;
      dynamicLru.erase(entry->second.lruPosition);
    }
    meshes.erase(entry);
  }

  void clearMeshes() {
    meshes.clear();
    dynamicLru.clear();
    meshBytes = 0;
    dynamicMeshBytes = 0;
    dynamicMeshCount = 0;
  }

  bool clearDynamicMeshes() {
    if (dynamicLru.empty()) {
      return false;
    }
    while (!dynamicLru.empty()) {
      eraseMesh(meshes.find(dynamicLru.front()));
    }
    lastRenderCache = {};
    ++resourceGeneration;
    return true;
  }

  // The LRU list is ordered by last use, oldest first. With
  // protectCurrentFrame, entries used by the frame being prepared (and so
  // referenced by its draws) are never evicted; they sit at the back.
  bool evictOldestUnusedDynamicMesh(bool protectCurrentFrame = true) {
    if (dynamicLru.empty()) {
      return false;
    }
    const auto victim = meshes.find(dynamicLru.front());
    if (protectCurrentFrame && victim->second.lastUsedFrame >= frameIndex) {
      return false;
    }
    eraseMesh(victim);
    lastRenderCache = {};
    ++resourceGeneration;
    return true;
  }

  bool trimDynamicMeshes(bool protectCurrentFrame = true) {
    bool evictedAny = false;
    while (dynamicMeshCount > profile.maxDynamicMeshEntries ||
           dynamicMeshBytes > profile.maxDynamicMeshBytes) {
      if (!evictOldestUnusedDynamicMesh(protectCurrentFrame)) {
        break;
      }
      evictedAny = true;
    }
    return evictedAny;
  }

  void touchDynamicMesh(SceneMesh3D &mesh) {
    mesh.lastUsedFrame = frameIndex;
    mesh.lastUsedOrder = ++dynamicAccessOrder;
    dynamicLru.splice(dynamicLru.end(), dynamicLru, mesh.lruPosition);
  }

  // Returns the retained dynamic mesh when its uploaded vertices were
  // converted from exactly `source` (held alive by the entry, so the
  // identity cannot be reused by another allocation).
  SceneMesh3D *reuseDynamicMesh(const std::string &key, const std::shared_ptr<const void> &source) {
    const auto found = meshes.find(key);
    if (found == meshes.end() || !source || found->second.contentSource != source) {
      return nullptr;
    }
    touchDynamicMesh(found->second);
    return &found->second;
  }

  bool dynamicBudgetBlocks(std::size_t bytes) const {
    return meshBytes > profile.maxMeshBytes - bytes ||
           dynamicMeshCount >= profile.maxDynamicMeshEntries ||
           dynamicMeshBytes > profile.maxDynamicMeshBytes - bytes;
  }

  // Updates (or allocates) a dynamic vertex buffer. Capacity is separate from
  // the active vertex count: shrinking or growing within capacity reuses the
  // buffer, growth beyond it reallocates with bounded geometric headroom.
  // Index buffers are immutable, so an index-count change reallocates.
  SceneMesh3D &dynamicMesh(const std::string &key, std::span<const SceneVertex3D> vertices,
                           std::span<const std::uint32_t> indices, const MeshBounds3D &bounds,
                           UploadTransaction &tx, std::shared_ptr<const void> contentSource = {}) {
    if (vertices.empty()) {
      throw Error("resource_limit", "Scene dynamic mesh budget exceeded");
    }
    auto *updates = tx.batch();
    const auto vertexCount = static_cast<int>(vertices.size());
    auto found = meshes.find(key);
    int previousCapacity = 0;
    if (found != meshes.end() && (found->second.indexCount != static_cast<int>(indices.size()) ||
                                  found->second.vertexCapacity < vertexCount)) {
      previousCapacity = found->second.vertexCapacity;
      eraseMesh(found);
      found = meshes.end();
    }
    if (found == meshes.end()) {
      const std::size_t indexBytes = indices.size_bytes();
      const auto bytesFor = [&](std::size_t capacity) {
        return capacity * sizeof(SceneVertex3D) + indexBytes;
      };
      const std::size_t exactBytes = bytesFor(vertices.size());
      if (exactBytes > profile.maxMeshBytes || exactBytes > profile.maxDynamicMeshBytes) {
        throw Error("resource_limit", "Scene dynamic mesh budget exceeded");
      }
      // Headroom only for buffers that already outgrew a previous capacity.
      std::size_t capacity = vertices.size();
      if (previousCapacity > 0) {
        const std::size_t grown = std::max(vertices.size(), std::size_t(previousCapacity) * 3 / 2);
        if (bytesFor(grown) <= profile.maxDynamicMeshBytes / 4) {
          capacity = grown;
        }
      }
      std::size_t bytes = bytesFor(capacity);
      while (dynamicBudgetBlocks(bytes)) {
        if (!evictOldestUnusedDynamicMesh()) {
          break;
        }
      }
      if (dynamicBudgetBlocks(bytes) && capacity != vertices.size()) {
        capacity = vertices.size();
        bytes = exactBytes;
      }
      if (dynamicBudgetBlocks(bytes)) {
        throw Error("resource_limit", "Scene dynamic mesh budget exceeded");
      }
      SceneMesh3D result;
      result.vertexCapacity = static_cast<int>(capacity);
      result.indexCount = static_cast<int>(indices.size());
      result.bytes = bytes;
      result.dynamic = true;
      result.vertices.reset(rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::VertexBuffer,
                                           static_cast<quint32>(capacity * sizeof(SceneVertex3D))));
      if (!result.vertices->create()) {
        throw Error("render", "Scene dynamic vertex allocation failed");
      }
      if (!indices.empty()) {
        result.indices.reset(rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::IndexBuffer,
                                            static_cast<quint32>(indexBytes)));
        if (!result.indices->create()) {
          throw Error("render", "Scene dynamic index allocation failed");
        }
      }
      tx.recordMesh(key);
      if (result.indices) {
        updates->uploadStaticBuffer(result.indices.get(), indices.data());
      }
      found = meshes.emplace(key, std::move(result)).first;
      found->second.lruPosition = dynamicLru.insert(dynamicLru.end(), key);
      meshBytes += bytes;
      dynamicMeshBytes += bytes;
      ++dynamicMeshCount;
      ++dynamicMeshAllocations;
    }
    auto &mesh = found->second;
    touchDynamicMesh(mesh);
    mesh.vertexCount = vertexCount;
    updates->updateDynamicBuffer(mesh.vertices.get(), 0, static_cast<quint32>(vertices.size_bytes()),
                                 vertices.data());
    setMeshBounds(mesh, bounds);
    if (mesh.contentSource != contentSource) {
      mesh.contentSource = std::move(contentSource);
      tx.recordDynamicContent(key);
    }
    return mesh;
  }

  // Uploads one immutable mesh, optionally with a GPU-skinning weight stream,
  // and records it in the transaction so an unsubmitted batch rolls it back.
  SceneMesh3D &immutableMesh(const std::string &id, std::span<const SceneVertex3D> vertices,
                             std::span<const SceneSkinVertex3D> skinWeights,
                             std::span<const std::uint32_t> indices, UploadTransaction &tx) {
    const std::size_t bytes = vertices.size_bytes() + skinWeights.size_bytes() + indices.size_bytes();
    if (vertices.empty() || (!skinWeights.empty() && skinWeights.size() != vertices.size()) ||
        bytes > profile.maxMeshBytes) {
      throw Error("resource_limit", "Scene GPU mesh cache budget exceeded");
    }
    while (meshBytes > profile.maxMeshBytes - bytes) {
      if (!evictOldestUnusedDynamicMesh()) {
        break;
      }
    }
    if (meshBytes > profile.maxMeshBytes - bytes) {
      throw Error("resource_limit", "Scene GPU mesh cache budget exceeded");
    }
    SceneMesh3D result;
    result.vertexCount = static_cast<int>(vertices.size());
    result.indexCount = static_cast<int>(indices.size());
    result.vertices.reset(rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer,
                                         static_cast<quint32>(vertices.size_bytes())));
    if (!result.vertices->create()) {
      throw Error("render", "Scene vertex buffer allocation failed");
    }
    if (!skinWeights.empty()) {
      result.skinWeights.reset(rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer,
                                              static_cast<quint32>(skinWeights.size_bytes())));
      if (!result.skinWeights->create()) {
        throw Error("render", "Scene skinned vertex buffer allocation failed");
      }
    }
    if (!indices.empty()) {
      result.indices.reset(rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::IndexBuffer,
                                          static_cast<quint32>(indices.size_bytes())));
      if (!result.indices->create()) {
        throw Error("render", "Scene index buffer allocation failed");
      }
    }
    tx.recordMesh(id);
    auto *update = tx.batch();
    update->uploadStaticBuffer(result.vertices.get(), vertices.data());
    if (result.skinWeights) {
      update->uploadStaticBuffer(result.skinWeights.get(), skinWeights.data());
    }
    if (result.indices) {
      update->uploadStaticBuffer(result.indices.get(), indices.data());
    }
    setMeshBounds(result, vertices);
    result.bytes = bytes;
    auto &inserted = meshes.emplace(id, std::move(result)).first->second;
    meshBytes += bytes;
    return inserted;
  }

  // Primitive geometry is generated only on a cache miss.
  SceneMesh3D &primitiveMesh(schema::NativeGameVisualPrimitiveShape shape, UploadTransaction &tx) {
    const char *key = primitiveMeshKey(shape);
    if (auto found = meshes.find(key); found != meshes.end()) {
      return found->second;
    }
    const auto vertices = buildPrimitiveMesh(shape);
    return immutableMesh(key, vertices, {}, {}, tx);
  }

  void ensureSkinPaletteBuffer(std::size_t requiredBytes) {
    if (skinPaletteBuffer && skinPaletteCapacity >= requiredBytes) {
      return;
    }
    if (requiredBytes > kMaxSkinPaletteBufferBytes) {
      throw Error("resource_limit", "Scene GPU skin palette buffer budget exceeded");
    }
    const std::size_t grown =
        std::max(requiredBytes, std::max(kInitialSkinPaletteBytes, skinPaletteCapacity * 2));
    const std::size_t newCapacity = std::min(kMaxSkinPaletteBufferBytes, grown);
    const bool replacing = skinPaletteBuffer != nullptr;
    std::unique_ptr<QRhiBuffer> next(rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer,
                                                    static_cast<int>(newCapacity)));
    if (!next->create()) {
      throw Error("render", "Scene skin palette buffer allocation failed");
    }
    if (replacing && rhi->isRecordingFrame()) {
      deferredRetiredBuffers.push_back(std::move(skinPaletteBuffer));
    }
    skinPaletteBuffer = std::move(next);
    skinPaletteCapacity = newCapacity;
    if (replacing) {
      forwardPass.invalidateBindings();
      shadowPass.invalidateBindings();
      prepass.invalidateBindings();
    }
  }

  void ensureInstanceBuffer(std::size_t requiredBytes) {
    if (instanceBuffer && instanceBufferCapacity >= requiredBytes) {
      return;
    }
    if (requiredBytes > kMaxInstanceBufferBytes) {
      throw Error("resource_limit", "Scene GPU instance buffer budget exceeded");
    }
    const std::size_t grown =
        std::max(requiredBytes, std::max(kInitialInstanceBufferBytes, instanceBufferCapacity * 2));
    const std::size_t newCapacity = std::min(kMaxInstanceBufferBytes, grown);
    std::unique_ptr<QRhiBuffer> next(rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::VertexBuffer,
                                                    static_cast<int>(newCapacity)));
    if (!next->create()) {
      throw Error("render", "Scene instance buffer allocation failed");
    }
    instanceBuffer = std::move(next);
    instanceBufferCapacity = newCapacity;
  }

  void buildInstancedBatches(QRhiResourceUpdateBatch *update) {
    instancedBatches.clear();
    instanceUploadScratch.clear();
    instanceBufferUsedBytes = 0;
    lastInstancedEntityCount = 0;

    representativeScratch.resize(draws.size());
    for (std::uint32_t i = 0; i < draws.size(); ++i) {
      draws[i].instanced = false;
      representativeScratch[i] = i;
    }
    const bool instancingSupported = rhi != nullptr && (rhi->backend() == QRhi::Null ||
                                                        rhi->isFeatureSupported(QRhi::Instancing));
    if (!instancingSupported || draws.size() < 2) {
      return;
    }

    // Group eligible draws by exact forward compatibility without per-frame
    // tree or nested-vector allocation: sort (hash, draw) pairs, split each
    // equal-hash run into exactly-equal classes, then restore first-encounter
    // order of the classes.
    auto &keyed = instancingKeyScratch;
    auto &members = instancingMemberScratch;
    auto &groups = instancingGroupScratch;
    keyed.clear();
    members.clear();
    groups.clear();
    for (std::size_t i = 0; i < draws.size(); ++i) {
      const auto &draw = draws[i];
      if (!draw.mesh || draw.mesh->dynamic ||
          (draw.mesh->indexCount <= 0 && draw.mesh->vertexCount <= 0) || draw.skinned ||
          draw.decal || draw.cameraRelative || draw.additive || !draw.depthWrite ||
          draw.material.surface[3] >= 1.5F) {
        continue;
      }
      keyed.emplace_back(instancingHash(draw), static_cast<std::uint32_t>(i));
    }
    std::stable_sort(keyed.begin(), keyed.end(),
                     [](const auto &a, const auto &b) { return a.first < b.first; });
    for (std::size_t runBegin = 0; runBegin < keyed.size();) {
      std::size_t runEnd = runBegin + 1;
      while (runEnd < keyed.size() && keyed[runEnd].first == keyed[runBegin].first) {
        ++runEnd;
      }
      // A run almost always holds one class; hash collisions split it. Taken
      // entries are marked by replacing their draw index with UINT32_MAX.
      for (std::size_t lead = runBegin; lead < runEnd; ++lead) {
        if (keyed[lead].second == std::numeric_limits<std::uint32_t>::max()) {
          continue;
        }
        const auto start = static_cast<std::uint32_t>(members.size());
        const auto &leadDraw = draws[keyed[lead].second];
        for (std::size_t j = lead; j < runEnd; ++j) {
          auto &candidate = keyed[j].second;
          if (candidate != std::numeric_limits<std::uint32_t>::max() &&
              (j == lead || instancingCompatible(leadDraw, draws[candidate]))) {
            members.push_back(candidate);
            candidate = std::numeric_limits<std::uint32_t>::max();
          }
        }
        const auto count = static_cast<std::uint32_t>(members.size()) - start;
        if (count >= 2) {
          groups.push_back({members[start], start, count});
        }
      }
      runBegin = runEnd;
    }
    std::sort(groups.begin(), groups.end(),
              [](const auto &a, const auto &b) { return a.firstDraw < b.firstDraw; });

    instancedEntitySeenScratch.assign(entityIdTable.size(), 0);
    for (const auto &group : groups) {
      const std::size_t batchBytes = std::size_t(group.count) * sizeof(SceneInstanceData3D);
      const std::size_t currentBytes = instanceUploadScratch.size() * sizeof(SceneInstanceData3D);
      if (batchBytes > kMaxInstanceBufferBytes ||
          currentBytes > kMaxInstanceBufferBytes - batchBytes) {
        continue;
      }
      SceneInstancedBatch3D batch;
      batch.representativeDraw = group.firstDraw;
      batch.instanceOffsetBytes = static_cast<quint32>(currentBytes);
      batch.instanceCount = group.count;
      const auto groupMembers = std::span(members).subspan(group.start, group.count);
      // Casters first, each side in first-encounter order.
      for (const bool casters : {true, false}) {
        for (const std::uint32_t drawIdx : groupMembers) {
          auto &draw = draws[drawIdx];
          if (draw.cast != casters) {
            continue;
          }
          draw.instanced = true;
          representativeScratch[drawIdx] = group.firstDraw;
          instanceUploadScratch.push_back(SceneInstanceData3D{draw.material.model});
          if (casters) {
            ++batch.castInstanceCount;
          }
          if (draw.entityPickId > 0 && draw.entityPickId < instancedEntitySeenScratch.size() &&
              instancedEntitySeenScratch[draw.entityPickId] == 0) {
            instancedEntitySeenScratch[draw.entityPickId] = 1;
            ++lastInstancedEntityCount;
          }
        }
      }
      instancedBatches.push_back(batch);
    }

    if (!instanceUploadScratch.empty()) {
      const std::size_t bytes = instanceUploadScratch.size() * sizeof(SceneInstanceData3D);
      ensureInstanceBuffer(bytes);
      update->updateDynamicBuffer(instanceBuffer.get(), 0, static_cast<int>(bytes),
                                  instanceUploadScratch.data());
      instanceBufferUsedBytes = bytes;
    }
  }

  // Compact material UBO slots: every non-instanced draw and each instanced
  // batch representative gets one slot; batch members reuse the
  // representative's slot, which is the only one forward and shadow read.
  // Must run after buildInstancedBatches().
  void uploadMaterials(QRhiResourceUpdateBatch *update) {
    int nextSlot = 0;
    for (std::size_t i = 0; i < draws.size(); ++i) {
      const std::uint32_t representative =
          i < representativeScratch.size() ? representativeScratch[i] : std::uint32_t(i);
      draws[i].uniform = representative == i ? nextSlot++ : draws[representative].uniform;
    }
    const auto stride = static_cast<std::size_t>(materialStride);
    materialUploadScratch.resize(static_cast<std::size_t>(nextSlot) * stride);
    for (std::size_t i = 0; i < draws.size(); ++i) {
      if (i < representativeScratch.size() && representativeScratch[i] != i) {
        continue;
      }
      std::memcpy(materialUploadScratch.data() +
                      static_cast<std::size_t>(draws[i].uniform) * stride,
                  &draws[i].material, sizeof(MaterialUniform3D));
    }
    if (!materialUploadScratch.empty()) {
      update->updateDynamicBuffer(materialBuffer.get(), 0,
                                  static_cast<quint32>(materialUploadScratch.size()),
                                  materialUploadScratch.data());
    }
  }



  void initialize(QRhi *device, int sampleCount) {
    rhi = device;
    for (int i = 0; i < 256; ++i) {
      srgbToLinearHalf[static_cast<std::size_t>(i)] =
          qfloat16(srgbChannelToLinear(float(i) / 255));
    }
    materialStride = rhi->ubufAligned(sizeof(MaterialUniform3D));
    sceneBuffer.reset(
        rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(SceneUniform3D)));
    materialBuffer.reset(rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer,
                                        kMaxSceneDraws * materialStride));
    copyBuffer.reset(
        rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, sizeof(CopyUniform)));
    if (!sceneBuffer->create() || !materialBuffer->create() || !copyBuffer->create()) {
      throw Error("render", "Scene uniform buffer allocation failed");
    }
    ensureSkinPaletteBuffer(kInitialSkinPaletteBytes);
    animationPool = std::make_unique<WorkerPool>();
    animationWorkspaces.resize(animationPool->workerCount());
    clampSampler.reset(rhi->newSampler(QRhiSampler::Linear, QRhiSampler::Linear, QRhiSampler::None,
                                       QRhiSampler::ClampToEdge, QRhiSampler::ClampToEdge));
    shadowSampler.reset(rhi->newSampler(QRhiSampler::Linear, QRhiSampler::Linear, QRhiSampler::None,
                                        QRhiSampler::ClampToEdge, QRhiSampler::ClampToEdge));
    shadowSampler->setTextureCompareOp(QRhiSampler::LessOrEqual);
    if (!clampSampler->create() || !shadowSampler->create()) {
      throw Error("render", "Scene shared sampler creation failed");
    }
    dfg.reset(rhi->newTexture(QRhiTexture::RGBA16F, {16, 16}));
    whiteAoFormat =
        rhi->isTextureFormatSupported(QRhiTexture::R8) ? QRhiTexture::R8 : QRhiTexture::RGBA8;
    whiteAo.reset(rhi->newTexture(whiteAoFormat, {1, 1}));
    if (!dfg->create() || !whiteAo->create()) {
      throw Error("render", "Scene lighting target allocation failed");
    }
    outputLayoutSrb.reset(rhi->newShaderResourceBindings());
    outputLayoutSrb->setBindings(
        {QRhiShaderResourceBinding::uniformBuffer(
             0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage,
             copyBuffer.get()),
         QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage,
                                                   dfg.get(), clampSampler.get())});
    if (!outputLayoutSrb->create()) {
      throw Error("render", "Scene output layout bindings creation failed");
    }
    copyVertShader = loadSceneShader(":/game/shaders/scene_copy.vert.qsb");
    copyFragShader = loadSceneShader(":/game/shaders/scene_copy.frag.qsb");
    hudFragShader = loadSceneShader(":/game/shaders/scene_hud.frag.qsb");
    shadowPass.initialize(rhi);
    outputSamples = sampleCount;
  }

  void resize(QSize outputDimensions, QSize internalRenderDimensions) {
    if (size != outputDimensions) {
      hudFingerprint.reset();
      hudBindings.reset();
      hud.reset();
      boundHudTextureId = 0;
      size = outputDimensions;
    }
    if (renderSize != internalRenderDimensions) {
      forwardPass.resize(rhi, internalRenderDimensions);
      copiedTextureId = 0;
      renderSize = internalRenderDimensions;
    }
  }

  void ensureHudTexture() {
    if (hud && hud->pixelSize() == size) {
      return;
    }
    hudBindings.reset();
    boundHudTextureId = 0;
    hud.reset(rhi->newTexture(QRhiTexture::RGBA8, size));
    if (!hud->create()) {
      throw Error("render", "Scene HUD texture allocation failed");
    }
  }

  // Every pass binding that may reference a scene texture or mesh buffer.
  void invalidateSceneBindings() {
    forwardPass.invalidateBindings();
    shadowPass.invalidateBindings();
    prepass.invalidateBindings();
  }

  void eraseTexturesIf(const std::function<bool(const std::string &)> &predicate) {
    for (auto entry = textures.begin(); entry != textures.end();) {
      if (predicate(entry->first)) {
        entry = textures.erase(entry);
      } else {
        ++entry;
      }
    }
    // Byte and pixel totals are recomputed from the survivors.
    textureBytes = 0;
    texturePixels = 0;
    for (const auto &[id, entry] : textures) {
      textureBytes += entry.bytes;
      texturePixels += entry.pixels;
    }
  }

  // Invalidation domains: prepared models own model meshes, model textures,
  // decal projections and animation state; prepared images own only the
  // decal textures ("image:" keys). Primitive meshes, the DFG LUT and the
  // white AO fallback depend on neither and survive both.
  void syncAssetCaches(const std::shared_ptr<const SceneModels3D> &newModels,
                       const std::shared_ptr<const RenderImages> &newImages,
                       const schema::NativeGame3dDocument &document,
                       const schema::NativeFrame3D &frame, UploadTransaction &tx,
                       bool advanceFrame = true) {
    const bool modelsChanged = models != newModels;
    const bool imagesChanged = images != newImages;
    if (modelsChanged || imagesChanged) {
      invalidateSceneBindings();
      lastRenderCache = {};
      ++resourceGeneration;
      draws.clear();
      instancedBatches.clear();
    }
    if (modelsChanged) {
      for (auto entry = meshes.begin(); entry != meshes.end();) {
        if (entry->first.starts_with("primitive:")) {
          ++entry;
        } else {
          auto next = std::next(entry);
          eraseMesh(entry);
          entry = next;
        }
      }
      eraseTexturesIf([](const std::string &id) { return !id.starts_with("image:"); });
      imageKeys.clear();
      modelMeta.clear();
      dynamicCacheScope.reset();
      decals.clear();
      animationCursors.clear();
      models = newModels;
    }
    if (imagesChanged) {
      eraseTexturesIf([](const std::string &id) { return id.starts_with("image:"); });
      images = newImages;
    }
    const std::string activeSceneId =
        frame.sceneId.empty() ? document.initialSceneId : frame.sceneId;
    const DynamicCacheScope scope{document.id, document.revision, activeSceneId, frame.generation};
    if (!dynamicCacheScope.has_value() || *dynamicCacheScope != scope) {
      clearDynamicMeshes();
      animationCursors.clear();
      dynamicCacheScope = scope;
    }
    if (advanceFrame) {
      ++frameIndex;
    }
    if (!textures.contains("white")) {
      QImage white(1, 1, QImage::Format_RGBA8888);
      white.fill(Qt::white);
      texture("white", white, false, tx);
    }
    if (!textures.contains("normal")) {
      QImage normalImg(1, 1, QImage::Format_RGBA8888);
      normalImg.fill(QColor(128, 128, 255));
      texture("normal", normalImg, false, tx);
    }
  }

  void uploadDefaultDfgIfNeeded(UploadTransaction &tx) {
    if (defaultsUploaded) {
      return;
    }
    QFile lut(":/game/native-dfg.rg16f");
    if (!lut.open(QIODevice::ReadOnly) || lut.size() != 1024) {
      throw Error("render", "DFG material integration lookup is unavailable");
    }
    const auto rg = lut.readAll();
    const std::vector<std::uint8_t> lutBytes(rg.begin(), rg.end());
    if (assetDigest(lutBytes) != kDfgLutSha256) {
      throw Error("render", "DFG material integration digest mismatch");
    }
    QByteArray rgba(2048, 0);
    for (qsizetype pixel = 0; pixel < 256; ++pixel) {
      std::memcpy(rgba.data() + pixel * 8, rg.constData() + pixel * 4, 4);
      rgba[pixel * 8 + 7] = char(0x3c);
    }
    auto *update = tx.batch();
    update->uploadTexture(dfg.get(), QRhiTextureUploadDescription({QRhiTextureUploadEntry(
                                         0, 0, QRhiTextureSubresourceUploadDescription(rgba))}));
    const QByteArray whiteAoBytes =
        whiteAoFormat == QRhiTexture::R8 ? QByteArray(1, char(0xFF)) : QByteArray(4, char(0xFF));
    update->uploadTexture(whiteAo.get(),
                          QRhiTextureUploadDescription({QRhiTextureUploadEntry(
                              0, 0, QRhiTextureSubresourceUploadDescription(whiteAoBytes))}));
    defaultsUploaded = true;
    tx.markDefaultsUploaded();
  }

  ModelMeta &modelMetaFor(const std::string &assetId, const PreparedModel &model) {
    auto found = modelMeta.find(assetId);
    if (found != modelMeta.end() && found->second.model == &model) {
      return found->second;
    }
    ModelMeta meta;
    meta.model = &model;
    meta.restWorlds = computeRestWorldMatrices(model);
    const auto selected = selectedModelNodes(model);
    meta.materials.resize(model.materials.size() + 1);
    for (std::size_t m = 0; m <= model.materials.size(); ++m) {
      auto &material = meta.materials[m];
      if (m < model.materials.size()) {
        material.source = model.materials[m];
      }
      material.image = {material.source.image, material.source.normalImage,
                        material.source.metallicRoughnessImage};
    }
    bool anySkinned = false;
    bool anyBounds = false;
    MeshBounds3D bounds;
    for (std::size_t nodeIndex = 0; nodeIndex < model.nodes.size(); ++nodeIndex) {
      const auto &node = model.nodes[nodeIndex];
      if (!selected[nodeIndex] || node.mesh < 0) {
        continue;
      }
      ModelNodeMeta nodeMeta;
      nodeMeta.node = static_cast<std::uint32_t>(nodeIndex);
      nodeMeta.mesh = node.mesh;
      const auto skinIndex = static_cast<std::size_t>(node.skin);
      if (node.skin >= 0 && skinIndex < model.skins.size() &&
          !model.skins[skinIndex].joints.empty()) {
        const auto existing = std::find(meta.skins.begin(), meta.skins.end(), skinIndex);
        nodeMeta.skinSlot = static_cast<int>(existing - meta.skins.begin());
        if (existing == meta.skins.end()) {
          meta.skins.push_back(skinIndex);
        }
        anySkinned = true;
      }
      const auto &primitives = model.meshes.at(node.mesh);
      nodeMeta.firstPrimitive = static_cast<std::uint32_t>(meta.primitives.size());
      nodeMeta.primitiveCount = static_cast<std::uint32_t>(primitives.size());
      for (std::size_t i = 0; i < primitives.size(); ++i) {
        const auto &source = primitives[i];
        ModelPrimitiveMeta primitive;
        const auto suffix = std::to_string(node.mesh) + ":" + std::to_string(i);
        primitive.meshKey = assetId + ":" + suffix;
        if (nodeMeta.skinSlot >= 0) {
          primitive.skinnedKey = "skinned:" + assetId + ":" + suffix + ":" + std::to_string(skinIndex);
        }
        primitive.material = source.material >= 0 ? static_cast<std::uint32_t>(source.material)
                                                  : static_cast<std::uint32_t>(model.materials.size());
        if (!source.vertices.empty()) {
          QVector3D minimum(source.vertices.front().position[0], source.vertices.front().position[1],
                            source.vertices.front().position[2]);
          QVector3D maximum = minimum;
          for (const auto &v : source.vertices) {
            for (int axis = 0; axis < 3; ++axis) {
              minimum[axis] = std::min(minimum[axis], v.position[axis]);
              maximum[axis] = std::max(maximum[axis], v.position[axis]);
            }
          }
          primitive.bounds = {minimum, maximum};
          const auto world = transformBounds(primitive.bounds, meta.restWorlds.at(nodeIndex));
          bounds = anyBounds ? unionBounds(bounds, world) : world;
          anyBounds = true;
        }
        meta.primitives.push_back(std::move(primitive));
      }
      meta.drawNodes.push_back(nodeMeta);
    }
    meta.restBounds = bounds;
    meta.restBoundsValid = anyBounds && !anySkinned;
    if (found != modelMeta.end()) {
      found->second = std::move(meta);
      return found->second;
    }
    return modelMeta.emplace(assetId, std::move(meta)).first->second;
  }

  // Resolves (once per material) the content-addressed texture keys and
  // makes sure the textures exist in the cache.
  void resolveMaterialTextures(ModelMaterialMeta &material, const PreparedModel &model,
                               UploadTransaction &tx) {
    static constexpr std::array<const char *, 3> kSuffix{":srgb", ":linear", ":linear"};
    for (std::size_t channel = 0; channel < 3; ++channel) {
      if (material.image[channel] < 0) {
        continue;
      }
      const auto &image = model.images.at(static_cast<std::size_t>(material.image[channel]));
      if (!material.resolved[channel]) {
        auto digest = imageKeys.find(&image);
        if (digest == imageKeys.end()) {
          digest = imageKeys.emplace(&image, assetDigest(image.bytes)).first;
        }
        material.key[channel] = digest->second + kSuffix[channel];
        material.resolved[channel] = true;
      }
      if (!textures.contains(material.key[channel])) {
        texture(material.key[channel], decodeImage(image), channel == 0, tx);
      }
    }
  }

  QRhiTexture *textureFor(const std::string &key) const { return textures.at(key).value.get(); }

  SceneDraw3D &appendDraw(SceneMesh3D &gpuMesh, const MaterialUniform3D &matUniform,
                          const ModelMaterial &source, const QMatrix4x4 &view, bool cast,
                          bool decal = false, std::uint32_t entityPickId = 0, bool skinned = false,
                          quint32 skinPaletteOffset = 0, std::optional<float> depth = {}) {
    if (draws.size() >= static_cast<std::size_t>(kMaxSceneDraws)) {
      throw Error("resource_limit", "Scene draw budget exceeded");
    }
    auto &draw = draws.emplace_back();
    draw.mesh = &gpuMesh;
    draw.material = matUniform;
    draw.entityPickId = entityPickId;
    draw.cast = cast;
    draw.decal = decal;
    draw.depthWrite = source.alphaMode != "BLEND" && !decal;
    draw.mirrored = draw.material.model.matrix().determinant() < 0;
    draw.skinned = skinned;
    draw.skinPaletteOffset = skinPaletteOffset;
    draw.baseTexture = textureFor("white");
    draw.normalTexture = textureFor("normal");
    draw.metallicRoughnessTexture = draw.baseTexture;
    draw.baseSampler = source.baseColorSampler;
    draw.normalSampler = source.normalSampler;
    draw.metallicRoughnessSampler = source.metallicRoughnessSampler;
    draw.depth = depth.has_value() ? *depth
                                   : -view.map(draw.material.model.map(gpuMesh.center)).z();
    draw.uniform = static_cast<int>(draws.size() - 1);
    return draw;
  }

  void setDrawTextures(SceneDraw3D &draw, const ModelMaterialMeta &material) {
    draw.baseTexture = textureFor(material.key[0]);
    draw.normalTexture = textureFor(material.key[1]);
    draw.metallicRoughnessTexture = textureFor(material.key[2]);
  }

  AnimationCursorState &animationCursor(const std::string &entityId, std::size_t slot,
                                        const PreparedModel &model) {
    auto found = animationCursors.find(CursorKeyView{entityId, slot});
    if (found == animationCursors.end()) {
      found = animationCursors.emplace(CursorKey{entityId, slot}, CursorEntry{}).first;
    }
    auto &entry = found->second;
    if (entry.model != &model) {
      // Entity IDs can be reused with a different model.
      entry.state.reset();
      entry.model = &model;
    }
    entry.lastUsedFrame = frameIndex;
    return entry.state;
  }

  // Bounded retirement of cursors whose entities stopped animating. Runs
  // after evaluation, never while workers hold cursor pointers. Dropping a
  // cursor only costs a fresh keyframe search; the evaluated pose is the same.
  void retireAnimationCursors() {
    static constexpr std::uint64_t kRetireAfterFrames = 600;
    static constexpr std::size_t kMaxCursors = 8192;
    if (animationCursors.size() <= kMaxCursors && (frameIndex % 64) != 0) {
      return;
    }
    std::erase_if(animationCursors, [this](const auto &entry) {
      return entry.second.lastUsedFrame + kRetireAfterFrames < frameIndex;
    });
    while (animationCursors.size() > kMaxCursors) {
      auto oldest = std::min_element(animationCursors.begin(), animationCursors.end(),
                                     [](const auto &a, const auto &b) {
                                       return a.second.lastUsedFrame < b.second.lastUsedFrame;
                                     });
      if (oldest->second.lastUsedFrame >= frameIndex) {
        break;
      }
      animationCursors.erase(oldest);
    }
  }

  // Conservative camera-frustum test of a model-space box under `model`,
  // in OpenGL clip space (projection * view, no backend correction).
  static bool boxOutsideFrustum(const MeshBounds3D &box, const QMatrix4x4 &clipFromModel) {
    std::array<int, 6> outside{};
    for (int corner = 0; corner < 8; ++corner) {
      const QVector4D p = clipFromModel.map(
          QVector4D(corner & 1 ? box.maximum.x() : box.minimum.x(),
                    corner & 2 ? box.maximum.y() : box.minimum.y(),
                    corner & 4 ? box.maximum.z() : box.minimum.z(), 1.F));
      outside[0] += p.x() < -p.w();
      outside[1] += p.x() > p.w();
      outside[2] += p.y() < -p.w();
      outside[3] += p.y() > p.w();
      outside[4] += p.z() < -p.w();
      outside[5] += p.z() > p.w();
    }
    return std::any_of(outside.begin(), outside.end(), [](int count) { return count == 8; });
  }

  struct DrawCollectOptions {
    // OpenGL-convention projection * view for camera culling, or null to keep
    // every entity (picking, or callers without a camera frustum).
    const QMatrix4x4 *cullProjectionView = nullptr;
    // Shadow casters stay unculled while shadows are enabled: they can cast
    // into the view from outside it.
    bool shadowsEnabled = true;
  };

  std::size_t
  collectEntityDraws(const schema::NativeFrame3D &frame,
                     const std::vector<const schema::NativeFrameEntity3D *> &orderedEntities,
                     const DecalTransforms3D &world, const QMatrix4x4 &view,
                     UploadTransaction &tx) {
    return collectEntityDraws(frame, orderedEntities, world, view, tx, DrawCollectOptions{});
  }

  std::size_t
  collectEntityDraws(const schema::NativeFrame3D &frame,
                     const std::vector<const schema::NativeFrameEntity3D *> &orderedEntities,
                     const DecalTransforms3D &world, const QMatrix4x4 &view, UploadTransaction &tx,
                     const DrawCollectOptions &options) {
    draws.clear();
    entityIdTable.clear();
    entityIdTable.emplace_back(); // 0 = background / sky
    entityIdTableSnapshot.reset();
    lastSkinnedDrawCount = 0;
    lastSkinnedSkeletonCount = 0;
    lastCulledEntityCount = 0;
    skinPaletteUsedBytes = 0;
    std::size_t renderedEntityCount = 0;

    auto &prepared = entityPrepScratch;
    prepared.assign(orderedEntities.size(), EntityPrep{});
    skinSlotScratch.clear();
    entitySlotScratch.clear();
    poseSlotScratch.clear();
    animationRequestsScratch.clear();
    std::size_t totalScratchJoints = 0;
    std::size_t alignedSkinOffset = 0;

    // Pass 1: resolve prepared models, cull, and collect skinning jobs.
    // Identical pose inputs share one evaluation and one palette slot.
    for (std::size_t entityIdx = 0; entityIdx < orderedEntities.size(); ++entityIdx) {
      const auto &entity = *orderedEntities[entityIdx];
      if (!entity.visual.has_value()) {
        continue;
      }
      auto &prep = prepared[entityIdx];
      const auto &transform = world.at(entity.id);
      if (const auto *prim = std::get_if<schema::NativeGameVisualPrimitive>(&*entity.visual)) {
        if (options.cullProjectionView != nullptr &&
            !(options.shadowsEnabled && prim->castShadow.value_or(true))) {
          QMatrix4x4 m = transform;
          m.scale(vector(prim->size));
          static constexpr MeshBounds3D kUnitBox{{-.5F, -.75F, -.5F}, {.5F, .75F, .5F}};
          prep.culled = boxOutsideFrustum(kUnitBox, *options.cullProjectionView * m);
        }
        continue;
      }
      const auto *vis = std::get_if<schema::NativeFrameEntity3DVisualModel>(&*entity.visual);
      if (!vis) {
        continue;
      }
      const auto &id = vis->assetId;
      const auto modelEntry = models ? models->find(id) : SceneModels3D::const_iterator{};
      if (!models || modelEntry == models->end()) {
        throw Error("asset", "Scene model is not prepared: " + id);
      }
      const auto &model = *modelEntry->second;
      auto &meta = modelMetaFor(id, model);
      prep.meta = &meta;
      prep.animationIndex =
          static_cast<std::size_t>(std::max<int64_t>(0, vis->animation.value_or(0)));
      prep.animationTime = vis->animationTime.value_or(static_cast<double>(frame.tick) / 60.0);
      prep.animationLoop = vis->animationLoop.value_or(true);
      const bool animated = prep.animationIndex < model.animations.size();
      if (options.cullProjectionView != nullptr && meta.restBoundsValid && !animated &&
          !vis->cameraRelative.value_or(false) &&
          !(options.shadowsEnabled && vis->castShadow.value_or(true))) {
        prep.culled = boxOutsideFrustum(meta.restBounds, *options.cullProjectionView * transform);
      }
      if (prep.culled) {
        continue;
      }
      prep.firstSlot = static_cast<std::uint32_t>(entitySlotScratch.size());
      for (std::size_t local = 0; local < meta.skins.size(); ++local) {
        const std::size_t skinIndex = meta.skins[local];
        const PoseKey poseKey{&model, skinIndex, prep.animationIndex,
                              std::bit_cast<std::uint64_t>(prep.animationTime), prep.animationLoop};
        const auto [pose, inserted] =
            poseSlotScratch.try_emplace(poseKey, static_cast<std::uint32_t>(skinSlotScratch.size()));
        entitySlotScratch.push_back(pose->second);
        ++lastSkinnedSkeletonCount;
        if (!inserted) {
          continue;
        }
        const std::size_t jointCount = model.skins[skinIndex].joints.size();
        SkinSlotInfo info;
        info.paletteOffset = totalScratchJoints;
        info.jointCount = jointCount;
        info.gpuSkinned = jointCount <= kMaxGpuJoints;
        if (info.gpuSkinned) {
          info.gpuByteOffset = static_cast<quint32>(alignedSkinOffset);
          const int slotBytes = static_cast<int>(jointCount * sizeof(Affine3x4));
          alignedSkinOffset += static_cast<std::size_t>(rhi->ubufAligned(slotBytes));
        }
        totalScratchJoints += jointCount;
        skinSlotScratch.push_back(info);

        AnimationEvalRequest req;
        req.model = &model;
        req.skinIndex = skinIndex;
        req.clipIndex = prep.animationIndex;
        req.time = prep.animationTime;
        req.loop = prep.animationLoop;
        req.cursor = &animationCursor(entity.id, skinIndex, model);
        req.paletteOffset = info.paletteOffset;
        req.paletteCount = jointCount;
        req.visible = true;
        animationRequestsScratch.push_back(req);
      }
    }

    if (!animationRequestsScratch.empty()) {
      skinPaletteScratch.resize(totalScratchJoints);
      (void)AnimationSystem::evaluateBatch(animationRequestsScratch, skinPaletteScratch,
                                           animationWorkspaces, animationPool.get());
      if (alignedSkinOffset > 0) {
        ensureSkinPaletteBuffer(alignedSkinOffset + kSkinPaletteBlockBytes);
        skinPaletteUploadScratch.resize(alignedSkinOffset);
        for (const auto &slot : skinSlotScratch) {
          if (!slot.gpuSkinned) {
            continue;
          }
          std::memcpy(skinPaletteUploadScratch.data() + slot.gpuByteOffset,
                      skinPaletteScratch.data() + slot.paletteOffset,
                      slot.jointCount * sizeof(Affine3x4));
        }
        tx.batch()->updateDynamicBuffer(skinPaletteBuffer.get(), 0,
                                        static_cast<quint32>(alignedSkinOffset),
                                        skinPaletteUploadScratch.data());
        skinPaletteUsedBytes = alignedSkinOffset;
      }
    }

    // Pass 2: emit draws referencing immutable vertex buffers and GPU palette
    // offsets.
    for (std::size_t entityIdx = 0; entityIdx < orderedEntities.size(); ++entityIdx) {
      const auto &entity = *orderedEntities[entityIdx];
      if (!entity.visual.has_value()) {
        continue;
      }
      const auto &prep = prepared[entityIdx];
      if (prep.culled) {
        ++lastCulledEntityCount;
        continue;
      }
      const auto &transform = world.at(entity.id);
      if (const auto *prim = std::get_if<schema::NativeGameVisualPrimitive>(&*entity.visual)) {
        const auto pickId = static_cast<std::uint32_t>(entityIdTable.size());
        entityIdTable.push_back(entity.id);
        auto &gpu = primitiveMesh(prim->shape, tx);
        auto m = transform;
        m.scale(vector(prim->size));
        const auto mat = ForwardPbrPass3D::buildPrimitiveMaterial(*prim);
        auto &draw = appendDraw(
            gpu, ForwardPbrPass3D::buildMaterialUniform(mat, m, prim->receiveShadow.value_or(true)),
            mat, view, prim->castShadow.value_or(true), false, pickId);
        draw.depthWrite = true;
        ++renderedEntityCount;
        continue;
      }
      const auto *vis = std::get_if<schema::NativeFrameEntity3DVisualModel>(&*entity.visual);
      if (!vis || prep.meta == nullptr) {
        continue;
      }
      auto &meta = *prep.meta;
      const auto &model = *meta.model;
      const bool hasActiveAnimation = prep.animationIndex < model.animations.size();
      const bool cameraRelative = vis->cameraRelative.value_or(false);
      const bool receiveShadow = vis->receiveShadow.value_or(true);
      const bool castShadow = vis->castShadow.value_or(true);

      std::uint32_t pickId = 0;
      bool drewAny = false;
      for (const auto &nodeMeta : meta.drawNodes) {
        const bool hasValidSkin = nodeMeta.skinSlot >= 0;
        QMatrix4x4 drawModelMatrix = transform;
        if (!hasValidSkin) {
          QMatrix4x4 nodeMatrix;
          if (hasActiveAnimation) {
            if (animationWorkspaces.empty()) {
              animationWorkspaces.resize(1);
            }
            AnimationEvalRequest nodeReq;
            nodeReq.model = &model;
            nodeReq.clipIndex = prep.animationIndex;
            nodeReq.time = prep.animationTime;
            nodeReq.loop = prep.animationLoop;
            nodeReq.cursor = &animationCursor(entity.id, kNonSkinnedCursorSlot, model);
            const Affine3x4 worldAffine = AnimationSystem::evaluateJointWorld(
                model, nodeReq, static_cast<int>(nodeMeta.node), animationWorkspaces[0]);
            nodeMatrix = matrixFromAffine(worldAffine);
          } else {
            nodeMatrix = meta.restWorlds.at(nodeMeta.node);
          }
          drawModelMatrix = transform * nodeMatrix;
        }

        const auto &primitives = model.meshes.at(static_cast<std::size_t>(nodeMeta.mesh));
        for (std::uint32_t i = 0; i < nodeMeta.primitiveCount; ++i) {
          const auto &source = primitives[i];
          const auto &primitiveMeta = meta.primitives[nodeMeta.firstPrimitive + i];
          SceneMesh3D *gpu = nullptr;
          bool isGpuSkinned = false;
          quint32 skinPaletteOffset = 0;

          if (!hasValidSkin) {
            gpu = staticModelMesh(primitiveMeta.meshKey, source, tx);
          } else {
            const auto &slot = skinSlotScratch[entitySlotScratch[prep.firstSlot +
                                                                 std::size_t(nodeMeta.skinSlot)]];
            if (slot.gpuSkinned) {
              isGpuSkinned = true;
              skinPaletteOffset = slot.gpuByteOffset;
              gpu = skinnedModelMesh(primitiveMeta.skinnedKey, source, slot.jointCount, tx);
            } else {
              const std::span<const Affine3x4> palette(
                  skinPaletteScratch.data() + slot.paletteOffset, slot.jointCount);
              auto &vertices = vertexScratch;
              vertices.clear();
              vertices.reserve(source.vertices.size());
              for (const auto &v : source.vertices) {
                vertices.push_back(skinVertexCpuFallback(v, palette));
              }
              gpu = &dynamicMesh("dynamic:skin:" + entity.id + ":" + primitiveMeta.meshKey,
                                 vertices, source.indices, computeMeshBounds(vertices), tx);
            }
          }
          if (pickId == 0) {
            pickId = static_cast<std::uint32_t>(entityIdTable.size());
            entityIdTable.push_back(entity.id);
          }
          auto &material = meta.materials[primitiveMeta.material];
          resolveMaterialTextures(material, model, tx);
          auto &draw = appendDraw(
              *gpu,
              ForwardPbrPass3D::buildMaterialUniform(material.source, drawModelMatrix,
                                                     receiveShadow),
              material.source, view, castShadow, false, pickId, isGpuSkinned, skinPaletteOffset);
          setDrawTextures(draw, material);
          draw.cameraRelative = cameraRelative;
          if (isGpuSkinned) {
            ++lastSkinnedDrawCount;
          }
          drewAny = true;
        }
      }
      if (drewAny) {
        ++renderedEntityCount;
      }
    }
    shrinkScratch(vertexScratch, 1U << 18U);
    retireAnimationCursors();
    return renderedEntityCount;
  }

  SceneMesh3D *staticModelMesh(const std::string &key, const ModelPrimitive &source,
                               UploadTransaction &tx) {
    if (auto found = meshes.find(key); found != meshes.end()) {
      return &found->second;
    }
    auto &vertices = vertexScratch;
    vertices.clear();
    vertices.reserve(source.vertices.size());
    for (const auto &v : source.vertices) {
      vertices.push_back({v.position[0], v.position[1], v.position[2], v.normal[0], v.normal[1],
                          v.normal[2], v.uv[0], v.uv[1], v.color[0], v.color[1], v.color[2],
                          v.color[3]});
    }
    return &immutableMesh(key, vertices, {}, source.indices, tx);
  }

  SceneMesh3D *skinnedModelMesh(const std::string &key, const ModelPrimitive &source,
                                std::size_t jointCount, UploadTransaction &tx) {
    if (auto found = meshes.find(key); found != meshes.end()) {
      return &found->second;
    }
    const std::size_t maxJoint = jointCount - 1;
    auto &vertices = vertexScratch;
    vertices.clear();
    vertices.reserve(source.vertices.size());
    std::vector<SceneSkinVertex3D> skinWeights;
    skinWeights.reserve(source.vertices.size());
    for (const auto &v : source.vertices) {
      vertices.push_back({v.position[0], v.position[1], v.position[2], v.normal[0], v.normal[1],
                          v.normal[2], v.uv[0], v.uv[1], v.color[0], v.color[1], v.color[2],
                          v.color[3]});
      std::array<float, 4> jIdx{};
      std::array<float, 4> jWeight{};
      float weightSum = 0.0F;
      for (int k = 0; k < 4; ++k) {
        const float w = (std::isfinite(v.weights[k]) && v.weights[k] > 0.0F) ? v.weights[k] : 0.0F;
        jWeight[k] = w;
        weightSum += w;
        jIdx[k] = w > 0.0F ? static_cast<float>(std::min<std::size_t>(v.joints[k], maxJoint)) : 0.0F;
      }
      if (weightSum > 1e-6F) {
        for (int k = 0; k < 4; ++k) {
          jWeight[k] /= weightSum;
        }
      } else {
        jIdx = {0.0F, 0.0F, 0.0F, 0.0F};
        jWeight = {1.0F, 0.0F, 0.0F, 0.0F};
      }
      skinWeights.push_back(
          {jIdx[0], jIdx[1], jIdx[2], jIdx[3], jWeight[0], jWeight[1], jWeight[2], jWeight[3]});
    }
    return &immutableMesh(key, vertices, skinWeights, source.indices, tx);
  }

  std::size_t copyFinalAndHud(QRhiCommandBuffer *cb, QRhiRenderTarget *output, QRhiTexture *source,
                              bool drawHud, ResourceUpdateBatchGuard *overlayUpdates = nullptr,
                              bool drawEditorOverlay = false) {
    const int samples = output->sampleCount();
    const auto passFormat = output->renderPassDescriptor()->serializedFormat();
    if (samples != outputPipelineSamples || passFormat != outputPassFormat ||
        !outputPassDescriptor) {
      copyPipeline.reset();
      hudPipeline.reset();
      auto *rpDesc = output->renderPassDescriptor();
      outputPassDescriptor.reset(rpDesc ? rpDesc->newCompatibleRenderPassDescriptor() : nullptr);
      outputPipelineSamples = samples;
      outputPassFormat = passFormat;
      outputSamples = samples;
    }
    const quint64 nextSourceId = textureId(source);
    if (copiedTextureId != nextSourceId || !copyBindings) {
      std::unique_ptr<QRhiShaderResourceBindings> nextCopyBindings(
          rhi->newShaderResourceBindings());
      nextCopyBindings->setBindings(
          {QRhiShaderResourceBinding::uniformBuffer(
               0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage,
               copyBuffer.get()),
           QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage,
                                                     source, clampSampler.get())});
      if (!nextCopyBindings->create()) {
        throw Error("render", "Scene final copy bindings creation failed");
      }
      copyBindings = std::move(nextCopyBindings);
      copiedTextureId = nextSourceId;
    }
    const quint64 nextHudId = textureId(hud.get());
    if (drawHud && (boundHudTextureId != nextHudId || !hudBindings)) {
      std::unique_ptr<QRhiShaderResourceBindings> nextHudBindings(
          rhi->newShaderResourceBindings());
      nextHudBindings->setBindings(
          {QRhiShaderResourceBinding::uniformBuffer(
               0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage,
               copyBuffer.get()),
           QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage,
                                                     hud.get(), clampSampler.get())});
      if (!nextHudBindings->create()) {
        throw Error("render", "Scene HUD bindings creation failed");
      }
      hudBindings = std::move(nextHudBindings);
      boundHudTextureId = nextHudId;
    }
    const auto create = [&](std::unique_ptr<QRhiGraphicsPipeline> &p, bool blend) {
      if (p) {
        return;
      }
      std::unique_ptr<QRhiGraphicsPipeline> next(rhi->newGraphicsPipeline());
      next->setTopology(QRhiGraphicsPipeline::Triangles);
      next->setSampleCount(samples);
      next->setShaderStages(
          {{QRhiShaderStage::Vertex, copyVertShader},
           {QRhiShaderStage::Fragment, blend ? hudFragShader : copyFragShader}});
      next->setShaderResourceBindings(outputLayoutSrb.get());
      next->setRenderPassDescriptor(outputPassDescriptor.get());
      QRhiGraphicsPipeline::TargetBlend b;
      b.enable = blend;
      b.srcColor = QRhiGraphicsPipeline::One;
      b.dstColor = QRhiGraphicsPipeline::OneMinusSrcAlpha;
      b.srcAlpha = QRhiGraphicsPipeline::One;
      b.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
      next->setTargetBlends({b});
      if (!next->create()) {
        throw Error("render", "Scene final pipeline creation failed");
      }
      p = std::move(next);
    };
    create(copyPipeline, false);
    if (drawHud) {
      create(hudPipeline, true);
    }
    cb->beginPass(output, Qt::black, {1, 0}, overlayUpdates ? overlayUpdates->take() : nullptr);
    cb->setGraphicsPipeline(copyPipeline.get());
    cb->setViewport({0, 0, float(size.width()), float(size.height())});
    cb->setShaderResources(copyBindings.get());
    cb->draw(3);
    std::size_t fullscreenDraws = 1;
    if (drawEditorOverlay) {
      editorOverlayPass.recordDraw(cb, size);
    }
    if (drawHud) {
      cb->setGraphicsPipeline(hudPipeline.get());
      cb->setViewport({0, 0, float(size.width()), float(size.height())});
      cb->setShaderResources(hudBindings.get());
      cb->draw(3);
      ++fullscreenDraws;
    }
    cb->endPass();
    return fullscreenDraws;
  }
};

Scene3D::Scene3D() : pendingPicks_(std::make_shared<PendingPickHolder>()) {}
Scene3D::~Scene3D() = default;

void Scene3D::cancelPendingPicks(bool flushRhiIfIdle) noexcept {
  if (!pendingPicks_) {
    return;
  }
  pendingPicks_->deliverCancelledCallbacks("pick reset");
  if (flushRhiIfIdle) {
    pendingPicks_->flushIdleDevices();
  }
  std::erase_if(pendingPicks_->inFlight,
                [](const auto &entry) { return !entry || entry->qrhiCompleted; });
}

void Scene3D::setEntityPickingEnabled(bool enabled) { entityPickingEnabled_ = enabled; }

bool Scene3D::entityPickingEnabled() const { return entityPickingEnabled_; }

void Scene3D::setGtaoEnabled(bool enabled) { gtaoEnabled_ = enabled; }

bool Scene3D::gtaoEnabled() const { return gtaoEnabled_; }

void Scene3D::setEditorOverlay(EditorOverlayState state) { overlay_ = std::move(state); }

const EditorOverlayState &Scene3D::editorOverlay() const { return overlay_; }

void Scene3D::setRenderProfile(RenderProfile profile) {
  const RenderProfile sanitized = sanitizeRenderProfile(std::move(profile));
  if (sanitized == profile_) {
    return;
  }
  profile_ = sanitized;
  dynamicResolution_.configure(profile_);
  if (pickState_) {
    pickState_->profile = profile_;
    pickState_->lastRenderCache = {};
    ++pickState_->resourceGeneration;
    if (!pickState_->rhi || !pickState_->rhi->isRecordingFrame()) {
      (void)pickState_->trimDynamicMeshes(/*protectCurrentFrame=*/false);
    } else {
      pickState_->pendingProfileTrim = true;
    }
  }
  if (state_) {
    state_->profile = profile_;
    state_->lastRenderCache = {};
    ++state_->resourceGeneration;
    const bool recording = state_->rhi != nullptr && state_->rhi->isRecordingFrame();
    if (!recording) {
      if (state_->trimDynamicMeshes(/*protectCurrentFrame=*/false)) {
        state_->draws.clear();
        state_->instancedBatches.clear();
      }
      state_->pendingProfileTrim = false;
    } else {
      state_->pendingProfileTrim = true;
    }
    if (state_->rhi != nullptr) {
      if (state_->textureBytes > profile_.maxTextureBytes ||
          state_->texturePixels > profile_.maxTexturePixels) {
        state_->invalidateSceneBindings();
        state_->textures.clear();
        state_->imageKeys.clear();
        state_->modelMeta.clear();
        state_->textureBytes = 0;
        state_->texturePixels = 0;
      }
      if (state_->meshBytes > profile_.maxMeshBytes) {
        state_->invalidateSceneBindings();
        state_->draws.clear();
        state_->instancedBatches.clear();
        state_->clearMeshes();
        state_->dynamicCacheScope.reset();
      }
      if (!profile_.postProcessingEnabled || !profile_.smaaEnabled) {
        state_->post.reset();
        state_->copiedTextureId = 0;
      }
      if (!profile_.gtaoAllowed) {
        state_->gtaoPass.reset();
        state_->lastGtaoTextureId = 0;
        state_->forwardPass.invalidateBindings();
      }
      if (!profile_.shadowsEnabled && state_->shadowPass.shadowLayerCount() > 0) {
        state_->shadowPass.initialize(state_->rhi);
        state_->forwardPass.invalidateBindings();
      }
    }
  }
}

void Scene3D::setRenderProfilePreset(RenderProfilePreset preset) {
  setRenderProfile(makeRenderProfile(preset));
}

const RenderProfile &Scene3D::renderProfile() const noexcept { return profile_; }

float Scene3D::activeResolutionScale() const noexcept { return dynamicResolution_.currentScale(); }

QSize Scene3D::activeRenderSize() const noexcept {
  return state_ ? state_->renderSize : QSize{};
}

void Scene3D::recordGpuFrameTimeMs(double frameTimeMs) noexcept {
  (void)dynamicResolution_.observeFrameTimeMs(frameTimeMs);
}

void Scene3D::suspendGpuResources() {
  ++gpuSuspendCount_;
  cancelPendingPicks(true);
  pickState_.reset();
  state_.reset();
  dynamicResolution_.reset();
}

void Scene3D::clearTransientPresentationState() {
  cancelPendingPicks(false);
  pickState_.reset();
  if (!state_) {
    return;
  }
  state_->lastRenderCache = {};
  ++state_->resourceGeneration;
  state_->draws.clear();
  state_->instancedBatches.clear();
  state_->prepass.reset();
  (void)state_->clearDynamicMeshes();
  state_->animationCursors.clear();
  state_->dynamicCacheScope.reset();
  state_->hudFingerprint.reset();
}

bool Scene3D::hasGpuResources() const noexcept {
  return state_ != nullptr && state_->rhi != nullptr;
}

std::uint64_t Scene3D::gpuSuspendCount() const noexcept { return gpuSuspendCount_; }

std::uint64_t Scene3D::gpuRecreateCount() const noexcept { return gpuRecreateCount_; }

std::size_t Scene3D::inFlightPickReadbackCount() const noexcept {
  if (!pendingPicks_) {
    return 0;
  }
  return static_cast<std::size_t>(std::count_if(
      pendingPicks_->inFlight.begin(), pendingPicks_->inFlight.end(),
      [](const auto &entry) { return entry && !entry->qrhiCompleted; }));
}

std::optional<std::string> Scene3D::pickEntityId(int pixelX, int pixelY) const {
  if (!state_) {
    return std::nullopt;
  }
  int mappedX = pixelX;
  int mappedY = pixelY;
  if (state_->size.isValid() && state_->renderSize.isValid() && state_->size != state_->renderSize &&
      state_->size.width() > 0 && state_->size.height() > 0) {
    if (pixelX < 0 || pixelY < 0 || pixelX >= state_->size.width() ||
        pixelY >= state_->size.height()) {
      return std::nullopt;
    }
    const int rw = state_->renderSize.width();
    const int rh = state_->renderSize.height();
    if (rw <= 0 || rh <= 0) {
      return std::nullopt;
    }
    mappedX = std::clamp(
        static_cast<int>(std::floor((static_cast<double>(pixelX) + 0.5) *
                                    static_cast<double>(rw) / static_cast<double>(state_->size.width()))),
        0, rw - 1);
    mappedY = std::clamp(
        static_cast<int>(std::floor((static_cast<double>(pixelY) + 0.5) *
                                    static_cast<double>(rh) / static_cast<double>(state_->size.height()))),
        0, rh - 1);
  }
  return state_->prepass.pickEntityId(mappedX, mappedY);
}

std::optional<std::string> Scene3D::pickEntity(QRhi *rhi, QSize viewportSize,
                                               const schema::NativeGame3dDocument &document,
                                               const schema::NativeFrame3D &frame,
                                               const std::shared_ptr<const SceneModels3D> &models,
                                               const std::shared_ptr<const RenderImages> &images,
                                               int pixelX, int pixelY) {
  if (!rhi || viewportSize.width() <= 0 || viewportSize.height() <= 0 || pixelX < 0 ||
      pixelY < 0 || pixelX >= viewportSize.width() || pixelY >= viewportSize.height()) {
    return std::nullopt;
  }
  State::ensure(state_, rhi, 1, false, profile_, gpuRecreateCount_);
  auto &s = *state_;
  s.releaseRetiredResourcesForNewFrame(nullptr);
  s.lastRenderCache.valid = false;
  s.lastRenderCache.prepassReady = false;

  QRhiCommandBuffer *cb = nullptr;
  if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess) {
    throw Error("render", "Prepass offscreen frame begin failed");
  }
  try {
    State::UploadTransaction tx(s, rhi->nextResourceUpdateBatch());
    s.syncAssetCaches(models, images, document, frame, tx, false);
    const auto cam = prepareCamera3D(rhi, viewportSize, document, frame);

    DecalTransforms3D world;
    std::vector<const schema::NativeFrameEntity3D *> orderedEntities;
    resolveWorldTransformsAndOrder(frame, world, orderedEntities, s.worldOrderScratch);
    (void)s.collectEntityDraws(frame, orderedEntities, world, cam.view, tx);

    const auto prepassInput =
        s.buildPrepassInput(cb, viewportSize, cam.viewProjection, /*writeEntityIds=*/true,
                            /*requestReadback=*/true);
    (void)s.prepass.execute(prepassInput, tx.batchRef());
    tx.commitIfSubmitted();
  } catch (...) {
    (void)rhi->endOffscreenFrame();
    throw;
  }
  if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) {
    throw Error("render", "Prepass offscreen frame end failed");
  }
  return s.prepass.pickEntityId(pixelX, pixelY);
}

void Scene3D::requestPickInFrame(QRhi *rhi, QRhiCommandBuffer *cb, QSize viewportSize,
                                 const schema::NativeGame3dDocument &document,
                                 const schema::NativeFrame3D &frame,
                                 const std::shared_ptr<const SceneModels3D> &models,
                                 const std::shared_ptr<const RenderImages> &images, int pixelX,
                                 int pixelY,
                                 std::function<void(std::optional<std::string>)> onResult) {
  if (!rhi || !cb || viewportSize.width() <= 0 || viewportSize.height() <= 0 || pixelX < 0 ||
      pixelY < 0 || pixelX >= viewportSize.width() || pixelY >= viewportSize.height()) {
    if (onResult) {
      onResult(std::nullopt);
    }
    return;
  }
  State::ensure(state_, rhi, 1, false, profile_, gpuRecreateCount_);
  auto &primary = *state_;
  pickFingerprintWindow_ = 60;

  // Prune physically completed async readbacks before queueing a new one.
  auto &inFlight = pendingPicks_->inFlight;
  std::erase_if(inFlight, [](const auto &entry) { return !entry || entry->qrhiCompleted; });
  const std::size_t activePending = static_cast<std::size_t>(std::count_if(
      inFlight.begin(), inFlight.end(),
      [](const auto &entry) { return entry && !entry->cancelled; }));
  if (activePending >= PendingPickHolder::kMaxPendingPickReadbacks ||
      inFlight.size() >= PendingPickHolder::kMaxInFlightPickReadbacks) {
    if (onResult) {
      onResult(std::nullopt);
    }
    return;
  }

  const auto camera = resolveCamera3D(document, frame);
  const auto primarySig = computeFramePickSignature(
      document, frame, camera, models.get(), images.get(), viewportSize, primary.resourceGeneration);
  const bool canReusePrimaryDraws = primary.lastRenderCache.valid &&
                                    primary.lastRenderCache.cb == cb &&
                                    primary.lastRenderCache.signature.has_value() &&
                                    *primary.lastRenderCache.signature == primarySig;

  State *targetState = &primary;
  QRhiTexture *entityIdTexture = nullptr;

  if (canReusePrimaryDraws && primary.lastRenderCache.prepassReady &&
      primary.prepass.entityIdTexture() != nullptr &&
      primary.prepass.entityIdTexture()->pixelSize() == viewportSize) {
    entityIdTexture = primary.prepass.entityIdTexture();
  } else if (canReusePrimaryDraws) {
    State::UploadTransaction tx(primary, rhi->nextResourceUpdateBatch());
    const auto prepassInput = primary.buildPrepassInput(
        cb, viewportSize, primary.lastRenderCache.viewProjection, /*writeEntityIds=*/true,
        /*requestReadback=*/false);
    const auto prepassOut = primary.prepass.execute(prepassInput, tx.batchRef());
    tx.commitIfSubmitted();
    entityIdTexture = prepassOut.entityIdTexture;
    if (entityIdTexture != nullptr) {
      primary.lastRenderCache.prepassReady = true;
    }
  } else {
    // If primary state already recorded commands onto `cb`, isolate this
    // differing pick into a separate State so we never overwrite or destroy
    // primary skin palettes, dynamic meshes, or textures mid-frame (R1-8).
    const bool isolateFromPrimary = (primary.activeRecordingCb == cb);
    if (isolateFromPrimary) {
      std::uint64_t ignoredRecreates = 0;
      State::ensure(pickState_, rhi, 1, false, profile_, ignoredRecreates);
      targetState = pickState_.get();
    }
    auto &s = *targetState;
    s.releaseRetiredResourcesIfSafe(cb);

    const auto targetSig = computeFramePickSignature(
        document, frame, camera, models.get(), images.get(), viewportSize, s.resourceGeneration);
    if (s.lastRenderCache.valid && s.lastRenderCache.cb == cb && s.lastRenderCache.prepassReady &&
        s.lastRenderCache.signature.has_value() && *s.lastRenderCache.signature == targetSig &&
        s.prepass.entityIdTexture() != nullptr &&
        s.prepass.entityIdTexture()->pixelSize() == viewportSize) {
      entityIdTexture = s.prepass.entityIdTexture();
    } else {
      State::UploadTransaction tx(s, rhi->nextResourceUpdateBatch());
      s.lastRenderCache.valid = false;
      s.lastRenderCache.prepassReady = false;
      s.lastRenderCache.signature.reset();
      if (s.pendingProfileTrim) {
        (void)s.trimDynamicMeshes(/*protectCurrentFrame=*/true);
        s.pendingProfileTrim = false;
      }
      s.syncAssetCaches(models, images, document, frame, tx, false);
      const auto cam = prepareCamera3D(rhi, viewportSize, document, frame);

      DecalTransforms3D world;
      std::vector<const schema::NativeFrameEntity3D *> orderedEntities;
      resolveWorldTransformsAndOrder(frame, world, orderedEntities, s.worldOrderScratch);
      (void)s.collectEntityDraws(frame, orderedEntities, world, cam.view, tx);

      const auto prepassInput =
          s.buildPrepassInput(cb, viewportSize, cam.viewProjection, /*writeEntityIds=*/true,
                              /*requestReadback=*/false);
      const auto prepassOut = s.prepass.execute(prepassInput, tx.batchRef());
      tx.commitIfSubmitted();
      entityIdTexture = prepassOut.entityIdTexture;
      if (entityIdTexture != nullptr) {
        s.lastRenderCache.cb = cb;
        s.lastRenderCache.signature = computeFramePickSignature(
            document, frame, camera, models.get(), images.get(), viewportSize, s.resourceGeneration);
        s.lastRenderCache.viewProjection = cam.viewProjection;
        s.lastRenderCache.prepassReady = true;
        s.lastRenderCache.valid = true;
      }
    }
  }

  if (!entityIdTexture) {
    if (onResult) {
      onResult(std::nullopt);
    }
    return;
  }

  const bool yUp = rhi->isYUpInFramebuffer();
  const auto readbackDescOpt = targetState->prepass.pointReadback(pixelX, pixelY, yUp);
  if (!readbackDescOpt.has_value()) {
    if (onResult) {
      onResult(std::nullopt);
    }
    return;
  }
  const QRhiReadbackDescription &readbackDesc = *readbackDescOpt;

  auto entry = std::make_shared<PendingPickHolder::Entry>();
  entry->rhi = rhi;
  entry->yUp = yUp;
  entry->singlePixel = true;
  entry->pixelX = pixelX;
  entry->pixelY = pixelY;
  entry->entityIdTable = targetState->sharedEntityIdTable();
  entry->onResult = std::move(onResult);
  std::weak_ptr<PendingPickHolder> weakHolder = pendingPicks_;
  std::weak_ptr<PendingPickHolder::Entry> weakEntry = entry;
  entry->result.completed = [weakHolder, weakEntry]() {
    auto locked = weakEntry.lock();
    if (!locked) {
      return;
    }
    locked->qrhiCompleted = true;
    const bool deliver = !locked->cancelled;
    locked->cancelled = true;
    std::optional<std::string> picked;
    std::function<void(std::optional<std::string>)> callback;
    if (deliver && locked->entityIdTable) {
      picked = readEntityIdFromReadback(locked->result, locked->yUp, *locked->entityIdTable,
                                        locked->pixelX, locked->pixelY, locked->singlePixel);
      callback = std::move(locked->onResult);
    }
    if (auto holder = weakHolder.lock()) {
      std::erase_if(holder->inFlight,
                    [](const auto &item) { return !item || item->qrhiCompleted; });
    }
    if (callback) {
      callback(std::move(picked));
    }
  };
  ResourceUpdateBatchGuard rb(rhi->nextResourceUpdateBatch());
  if (!rb) {
    throw Error("render", "GPU resource update batch pool exhausted");
  }
  inFlight.push_back(entry);
  rb->readBackTexture(readbackDesc, &entry->result);
  cb->resourceUpdate(rb.take());
}

RenderReport Scene3D::renderTyped(QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *output,
                                  const schema::NativeGame3dDocument &document,
                                  const schema::NativeFrame3D &frame,
                                  const std::shared_ptr<const SceneModels3D> &models,
                                  const std::shared_ptr<const RenderImages> &images,
                                  const std::shared_ptr<const RenderFonts> &fonts) {
  const auto renderStart = std::chrono::steady_clock::now();
  const bool gpuTimestampsSupported = rhi != nullptr && rhi->isFeatureSupported(QRhi::Timestamps);
  const double rawGpuSec =
      (gpuTimestampsSupported && cb != nullptr) ? cb->lastCompletedGpuTime() : 0.0;
  const double gpuFrameMs =
      (std::isfinite(rawGpuSec) && rawGpuSec >= 0.0) ? (rawGpuSec * 1000.0) : 0.0;

  if (!frame.environment.has_value()) {
    throw Error("render", "Scene3D requires frame environment");
  }
  State::ensure(state_, rhi, output->sampleCount(), false, profile_, gpuRecreateCount_);
  auto &s = *state_;
  s.releaseRetiredResourcesForNewFrame(cb);
  if (pickState_) {
    pickState_->releaseRetiredResourcesForNewFrame(cb);
  }
  s.lastRenderCache.valid = false;
  s.lastRenderCache.prepassReady = false;
  s.lastRenderCache.signature.reset();
  if (profile_.dynamicResolutionEnabled && gpuTimestampsSupported && gpuFrameMs > 0.0) {
    (void)dynamicResolution_.observeFrameTimeMs(gpuFrameMs);
  }
  const QSize outputSize = output->pixelSize();
  const QSize internalRenderSize =
      computeScaledRenderSize(outputSize, dynamicResolution_.currentScale());
  const auto env = applyRenderProfileToEnvironment(*frame.environment, profile_);

  // R1-12 / R2-1: Validate PostFX target budget BEFORE allocating, resizing,
  // or recording any passes for this frame.
  const bool runPostFx = profile_.postProcessingEnabled && profile_.smaaEnabled;
  if (runPostFx) {
    const std::uint64_t requiredPostBytes =
        PostFX3D::requiredTargetBytes(internalRenderSize, env, rhi);
    if (requiredPostBytes > profile_.maxPostFxTargetBytes) {
      throw Error("resource_limit", "Scene PostFX target budget exceeded");
    }
  }

  s.resize(outputSize, internalRenderSize);
  State::UploadTransaction tx(s, rhi->nextResourceUpdateBatch());
  s.syncAssetCaches(models, images, document, frame, tx, true);
  if (s.pendingProfileTrim) {
    (void)s.trimDynamicMeshes(/*protectCurrentFrame=*/true);
    s.pendingProfileTrim = false;
  }
  s.uploadDefaultDfgIfNeeded(tx);

  const auto cam = prepareCamera3D(rhi, s.size, document, frame);

  SceneUniform3D scene;
  scene.viewProjection = cam.viewProjection;
  scene.view = cam.view;
  scene.inverseViewProjection = scene.viewProjection.inverted();
  scene.cameraNear = {cam.eye.x(), cam.eye.y(), cam.eye.z(), cam.near};
  scene.targetFar = {cam.destination.x(), cam.destination.y(), cam.destination.z(), cam.far};
  const auto ambient = parseLinearColor(env.ambient.color);
  const float ambientIntensity = static_cast<float>(env.ambient.intensity);
  scene.ambientCount = {ambient[0] * ambientIntensity, ambient[1] * ambientIntensity,
                        ambient[2] * ambientIntensity, 0};
  scene.backend = {rhi->isClipDepthZeroToOne() ? 1.F : 0.F, rhi->isYUpInFramebuffer() ? 1.F : -1.F,
                   float(s.renderSize.width()), float(s.renderSize.height())};
  if (env.fog.has_value()) {
    const auto &fog = *env.fog;
    scene.fogColorEnabled = parseLinearColor(fog.color, 1);
    scene.fogSettings = {static_cast<float>(fog.density), static_cast<float>(fog.baseHeight),
                         fog.omittedFields_.test(4) ? 1.F : static_cast<float>(fog.heightFalloff),
                         static_cast<float>(fog.maxOpacity)};
  }

  DecalTransforms3D world;
  std::vector<const schema::NativeFrameEntity3D *> orderedEntities;
  resolveWorldTransformsAndOrder(frame, world, orderedEntities, s.worldOrderScratch);

  // Match gameSkySunDirection3D: first matching directional light, then
  // the fixed default when no directional source is available.
  QVector3D sunDirection(0, .5F, -1);
  const schema::NativeGameEnvironment3DSkyProcedural *proceduralSky = nullptr;
  if (env.sky.has_value()) {
    proceduralSky = std::get_if<schema::NativeGameEnvironment3DSkyProcedural>(&*env.sky);
  }
  for (const auto *entry : orderedEntities) {
    if (!entry->light3d.has_value() ||
        !std::holds_alternative<schema::NativeGameLight3DDirectional>(*entry->light3d)) {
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
  const quint64 nextSkyTexId = State::textureId(s.sky.environmentTexture());
  if (s.skyTextureId != nextSkyTexId) {
    s.forwardPass.invalidateBindings();
    s.skyTextureId = nextSkyTexId;
  }
  scene.environment = {s.skyTextureId != 0 ? 1.F : 0.F, s.sky.intensity(), 8, 0};

  SkyCamera3D skyCamera;
  skyCamera.inverseViewProjection = scene.inverseViewProjection.matrix();
  skyCamera.cameraPosition = cam.eye;
  skyCamera.pixelSize = s.renderSize;
  skyCamera.far = cam.far;
  s.sky.prepareBackground(tx.batch(), s.forwardPass.hdrPassDescriptor(), skyCamera);

  ForwardPbrPass3D::packLights(scene, orderedEntities, world);
  State::DrawCollectOptions collectOpts;
  collectOpts.cullProjectionView = &cam.projectionView;
  collectOpts.shadowsEnabled = env.shadows.enabled;
  const std::size_t renderedEntityCount =
      s.collectEntityDraws(frame, orderedEntities, world, cam.view, tx, collectOpts);

  // Projected decals share the scene's PBR material and shadow response.
  // R1-4 / R2-13: retain GPU buffers when Decals3D returns the same immutable
  // projected vertex storage.
  const auto &decals = s.decals.prepareTyped(frame, models, world, &document);
  for (const auto &decal : decals) {
    if (!images || !images->contains(decal.assetId)) {
      throw Error("asset", "Scene decal image is not prepared: " + decal.assetId);
    }
    if (!decal.vertices || decal.vertices->empty()) {
      continue;
    }
    const auto key = "dynamic:decal:" + decal.entityId;
    SceneMesh3D *gpuMesh = s.reuseDynamicMesh(key, decal.vertices);
    if (!gpuMesh) {
      auto &vertices = s.vertexScratch;
      vertices.clear();
      vertices.reserve(decal.vertices->size());
      MeshBounds3D bounds;
      bool first = true;
      for (const auto &v : *decal.vertices) {
        vertices.push_back({v.x, v.y, v.z, v.nx, v.ny, v.nz, v.u, 1 - v.v});
        if (first) {
          bounds = {{v.x, v.y, v.z}, {v.x, v.y, v.z}};
          first = false;
        } else {
          bounds.minimum.setX(std::min(bounds.minimum.x(), v.x));
          bounds.minimum.setY(std::min(bounds.minimum.y(), v.y));
          bounds.minimum.setZ(std::min(bounds.minimum.z(), v.z));
          bounds.maximum.setX(std::max(bounds.maximum.x(), v.x));
          bounds.maximum.setY(std::max(bounds.maximum.y(), v.y));
          bounds.maximum.setZ(std::max(bounds.maximum.z(), v.z));
        }
      }
      gpuMesh = &s.dynamicMesh(key, vertices, {}, bounds, tx, decal.vertices);
    }
    ModelMaterial mat;
    mat.metallic = 0;
    mat.roughness = 1;
    mat.color = {1, 1, 1, decal.opacity};
    mat.alphaMode = "BLEND";
    mat.doubleSided = false;
    mat.baseColorSampler.wrapS = 33071;
    mat.baseColorSampler.wrapT = 33071;
    auto &draw = s.appendDraw(
        *gpuMesh, ForwardPbrPass3D::buildMaterialUniform(mat, QMatrix4x4(), true), mat, cam.view,
        false, true);
    const std::string decalTexKey = "image:" + decal.assetId + ":srgb";
    if (!s.textures.contains(decalTexKey)) {
      s.texture(decalTexKey, images->at(decal.assetId).convertToFormat(QImage::Format_RGBA8888),
                true, tx);
    }
    draw.baseTexture = s.textureFor(decalTexKey);
  }

  ParticleCamera3D particleCamera;
  particleCamera.viewProjection = scene.viewProjection.matrix();
  particleCamera.view = cam.view;
  const auto inverseView = cam.view.inverted();
  particleCamera.right = inverseView.mapVector({1, 0, 0});
  particleCamera.up = inverseView.mapVector({0, 1, 0});
  particleCamera.position = cam.eye;
  particleCamera.pixelSize = s.renderSize;
  particleCamera.linearDepth = s.forwardPass.linearDepthTexture();
  particleCamera.depthSampler = s.clampSampler.get();
  particleCamera.fogColor = {scene.fogColorEnabled[0], scene.fogColorEnabled[1],
                             scene.fogColorEnabled[2], scene.fogColorEnabled[3]};
  particleCamera.fogSettings = {scene.fogSettings[0], scene.fogSettings[1], scene.fogSettings[2],
                                scene.fogSettings[3]};
  for (const auto &draw : s.draws) {
    if (draw.material.surface[3] > 1.5F && !draw.decal) {
      particleCamera.transparentDepths.push_back(draw.depth);
    }
  }
  s.effects.prepareTyped(rhi, tx.batch(), s.forwardPass.transparentPassDescriptor(), frame,
                         particleCamera);
  tx.markEffectsPrepared();
  // One emitter may occupy multiple transparency runs. Keep every run
  // in a distinct buffer until all queued draws have completed.
  std::size_t particleMeshSlot = 0;
  for (const auto &batch : s.effects.meshBatches()) {
    if (batch.vertices.empty()) {
      continue;
    }
    auto &vertices = s.vertexScratch;
    vertices.clear();
    vertices.reserve(batch.vertices.size());
    MeshBounds3D bounds;
    bool first = true;
    for (const auto &v : batch.vertices) {
      vertices.push_back({v.x, v.y, v.z, v.nx, v.ny, v.nz, 0, 0, v.r, v.g, v.b, v.a});
      if (first) {
        bounds = {{v.x, v.y, v.z}, {v.x, v.y, v.z}};
        first = false;
      } else {
        bounds.minimum.setX(std::min(bounds.minimum.x(), v.x));
        bounds.minimum.setY(std::min(bounds.minimum.y(), v.y));
        bounds.minimum.setZ(std::min(bounds.minimum.z(), v.z));
        bounds.maximum.setX(std::max(bounds.maximum.x(), v.x));
        bounds.maximum.setY(std::max(bounds.maximum.y(), v.y));
        bounds.maximum.setZ(std::max(bounds.maximum.z(), v.z));
      }
    }
    auto &gpuMesh = s.dynamicMesh("dynamic:particle:" + std::to_string(particleMeshSlot++),
                                  vertices, {}, bounds, tx);
    ModelMaterial source;
    source.color = {1, 1, 1, 1};
    source.roughness = .8F;
    source.metallic = 0;
    source.alphaMode = "BLEND";
    source.doubleSided = false;
    auto m = ForwardPbrPass3D::buildMaterialUniform(source, QMatrix4x4(), false);
    m.flags[3] = batch.unlit ? 1.F : 0.F;
    auto &draw = s.appendDraw(gpuMesh, m, source, cam.view, false, false, 0, false, 0, batch.depth);
    draw.additive = batch.additive;
  }
  shrinkScratch(s.vertexScratch, 1U << 18U);
  (void)s.trimDynamicMeshes(/*protectCurrentFrame=*/true);
  if (s.dynamicMeshCount > profile_.maxDynamicMeshEntries ||
      s.dynamicMeshBytes > profile_.maxDynamicMeshBytes || s.meshBytes > profile_.maxMeshBytes) {
    throw Error("resource_limit", "Scene dynamic mesh budget exceeded");
  }
  s.buildInstancedBatches(tx.batch());
  s.uploadMaterials(tx.batch());

  ShadowPassPlanInput3D shadowPlanInput;
  shadowPlanInput.rhi = rhi;
  shadowPlanInput.environment = &env;
  shadowPlanInput.orderedEntities = &orderedEntities;
  shadowPlanInput.view = cam.view;
  shadowPlanInput.projection = cam.projection;
  shadowPlanInput.worldTransforms = &world;
  shadowPlanInput.updates = tx.batch();
  shadowPlanInput.localPointShadowsEnabled = profile_.localPointShadowsEnabled;
  if (!env.shadows.enabled && s.shadowPass.shadowLayerCount() > 0) {
    s.shadowPass.initialize(rhi);
    s.forwardPass.invalidateBindings();
  }
  if (s.shadowPass.plan(shadowPlanInput, scene)) {
    s.forwardPass.invalidateBindings();
  }

  tx.batch()->updateDynamicBuffer(s.sceneBuffer.get(), 0, sizeof(scene), &scene);
  CopyUniform copy;
  copy.correction = rhi->clipSpaceCorrMatrix();
  copy.parameters = {rhi->isYUpInFramebuffer() ? 1.F : 0.F, 0, 0, 0};
  tx.batch()->updateDynamicBuffer(s.copyBuffer.get(), 0, sizeof(copy), &copy);

  // R1-2 / R2-2: Skip HUD rasterization, upload, and draw when empty or unchanged.
  const Hud3DFingerprint hudFp = fingerprintHud3DTyped(document, frame, s.size, fonts);
  s.hudVisible = hudFp.visible;
  if (hudFp.visible) {
    s.ensureHudTexture();
    if (!s.hudFingerprint.has_value() || *s.hudFingerprint != hudFp) {
      tx.batch()->uploadTexture(s.hud.get(), paintHud3DTyped(document, frame, s.size, fonts));
      s.hudFingerprint = hudFp;
      tx.markHudUploaded();
    }
  } else {
    if (s.hud) {
      s.hudBindings.reset();
      s.hud.reset();
      s.boundHudTextureId = 0;
    }
    s.hudFingerprint.reset();
  }

  QRhiTexture *whiteTex = s.textureFor("white");

  ShadowPassExecuteInput3D shadowExecInput;
  shadowExecInput.rhi = rhi;
  shadowExecInput.cb = cb;
  shadowExecInput.materialBuffer = s.materialBuffer.get();
  shadowExecInput.materialStride = s.materialStride;
  shadowExecInput.skinPaletteBuffer = s.skinPaletteBuffer.get();
  shadowExecInput.instanceBuffer = s.instanceBuffer.get();
  shadowExecInput.textures = &s.textures;
  shadowExecInput.whiteTexture = whiteTex;
  shadowExecInput.samplers = &s.samplers;
  shadowExecInput.draws = &s.draws;
  shadowExecInput.instancedBatches = &s.instancedBatches;
  shadowExecInput.instanceData = &s.instanceUploadScratch;
  const auto shadowStats = s.shadowPass.execute(shadowExecInput, tx.batchRef());
  tx.commitIfSubmitted();

  const bool effectiveGtaoEnabled = gtaoEnabled_ && profile_.gtaoAllowed;
  PrepassOutput3D prepassOut;
  if (entityPickingEnabled_ || effectiveGtaoEnabled) {
    const auto prepassInput =
        s.buildPrepassInput(cb, s.renderSize, cam.viewProjection,
                            /*writeEntityIds=*/entityPickingEnabled_,
                            /*requestReadback=*/entityPickingEnabled_);
    prepassOut = s.prepass.execute(prepassInput, tx.batchRef());
    tx.commitIfSubmitted();
  }

  GtaoPassOutput3D gtaoOut;
  QRhiTexture *activeGtaoTexture = s.whiteAo.get();
  if (effectiveGtaoEnabled && prepassOut.depthTexture != nullptr) {
    GtaoPassInput3D gtaoInput;
    gtaoInput.rhi = rhi;
    gtaoInput.cb = cb;
    gtaoInput.size = computeScaledRenderSize(s.renderSize, profile_.gtaoResolutionScale);
    gtaoInput.depthTexture = prepassOut.depthTexture;
    gtaoInput.depthIsLinear = false;
    gtaoInput.fovDegrees = static_cast<float>(cam.camera.fov);
    gtaoInput.nearPlane = cam.near;
    gtaoInput.farPlane = cam.far;
    gtaoOut = s.gtaoPass.execute(gtaoInput, tx.batchRef());
    tx.commitIfSubmitted();
    if (gtaoOut.aoTexture != nullptr) {
      activeGtaoTexture = gtaoOut.aoTexture;
    }
  }
  const quint64 nextGtaoTexId = State::textureId(activeGtaoTexture);
  if (s.lastGtaoTextureId != nextGtaoTexId) {
    s.forwardPass.invalidateBindings();
    s.lastGtaoTextureId = nextGtaoTexId;
  }

  const auto background = parseLinearColor(env.background);
  const QColor backgroundColor = QColor::fromRgbF(background[0], background[1], background[2], 1);
  ForwardPbrPassInput3D forwardInput;
  forwardInput.rhi = rhi;
  forwardInput.cb = cb;
  forwardInput.size = s.renderSize;
  forwardInput.backgroundColor = backgroundColor;
  forwardInput.sceneBuffer = s.sceneBuffer.get();
  forwardInput.materialBuffer = s.materialBuffer.get();
  forwardInput.materialStride = s.materialStride;
  forwardInput.skinPaletteBuffer = s.skinPaletteBuffer.get();
  forwardInput.instanceBuffer = s.instanceBuffer.get();
  forwardInput.directionalDepth = s.shadowPass.directionalDepthTexture();
  forwardInput.pointDepth = s.shadowPass.pointDepthTexture();
  forwardInput.skyEnvironment = s.sky.environmentTexture();
  forwardInput.skySampler = s.sky.sampler();
  forwardInput.dfgTexture = s.dfg.get();
  forwardInput.gtaoTexture = activeGtaoTexture;
  forwardInput.clampSampler = s.clampSampler.get();
  forwardInput.shadowSampler = s.shadowSampler.get();
  forwardInput.textures = &s.textures;
  forwardInput.whiteTexture = whiteTex;
  forwardInput.samplers = &s.samplers;
  forwardInput.draws = &s.draws;
  forwardInput.instancedBatches = &s.instancedBatches;
  forwardInput.sky = &s.sky;
  forwardInput.effects = &s.effects;
  const auto forwardOutput = s.forwardPass.execute(forwardInput, tx.batchRef());
  tx.commitIfSubmitted();

  QRhiTexture *finalTex = forwardOutput.hdrTexture;
  PostFXReport3D postReport{};
  std::size_t postPasses = 0;
  std::size_t postTargetBytes = 0;
  if (runPostFx) {
    finalTex = s.post.renderTyped(rhi, cb, forwardOutput.hdrTexture, s.renderSize, env);
    postReport = s.post.reportTyped();
    postPasses = static_cast<std::size_t>(std::max(0, s.post.completedPasses()));
    postTargetBytes = s.post.targetBytes();
  } else {
    postReport.toneMapping = "none";
    postReport.antialias = "off";
    postReport.bloom = false;
    postReport.vignette = false;
    postReport.active = false;
  }

  std::size_t outputFullscreenDraws = 0;
  if (overlay_.mask != OverlayNone) {
    ResourceUpdateBatchGuard overlayUpdate(rhi->nextResourceUpdateBatch());
    if (!overlayUpdate) {
      throw Error("render", "GPU resource update batch pool exhausted");
    }
    const bool drawOverlay = s.editorOverlayPass.prepare(
        rhi, output, overlayUpdate.get(), cam.viewProjection, cam.eye, frame, overlay_, false,
        world);
    try {
      outputFullscreenDraws = s.copyFinalAndHud(
          cb, output, finalTex, s.hudVisible, drawOverlay ? &overlayUpdate : nullptr, drawOverlay);
    } catch (...) {
      if (overlayUpdate.get() != nullptr) {
        s.editorOverlayPass.invalidateUploadCache();
      }
      throw;
    }
  } else {
    outputFullscreenDraws = s.copyFinalAndHud(cb, output, finalTex, s.hudVisible);
  }

  s.activeRecordingCb = cb;
  s.lastRenderCache.cb = cb;
  if (entityPickingEnabled_ || pickFingerprintWindow_ > 0) {
    s.lastRenderCache.signature = computeFramePickSignature(
        document, frame, cam.camera, models.get(), images.get(), s.size, s.resourceGeneration);
    if (pickFingerprintWindow_ > 0) {
      --pickFingerprintWindow_;
    }
  } else {
    s.lastRenderCache.signature.reset();
  }
  s.lastRenderCache.viewProjection = cam.viewProjection;
  s.lastRenderCache.prepassReady = entityPickingEnabled_ &&
                                   prepassOut.entityIdTexture != nullptr &&
                                   s.renderSize == s.size;
  s.lastRenderCache.valid = true;

  const auto renderEnd = std::chrono::steady_clock::now();
  const double renderCpuMs =
      std::chrono::duration<double, std::milli>(renderEnd - renderStart).count();

  const std::size_t sceneDrawCalls = forwardOutput.drawCalls;
  const std::size_t skyBackgroundDraws =
      (s.sky.backgroundDrawChangesColor(backgroundColor) || s.effects.requiresLinearDepth()) ? 1 : 0;
  const std::size_t fullscreenDrawCalls =
      postPasses + gtaoOut.passCount + skyBackgroundDraws + outputFullscreenDraws;

  int effectiveShadowMapSize = 0;
  if (!env.omittedFields_.test(2) && env.shadows.enabled) {
    effectiveShadowMapSize = 1024;
    if (!env.shadows.omittedFields_.test(1)) {
      if (const auto *ms = std::get_if<int64_t>(&env.shadows.mapSize); ms && *ms > 0) {
        effectiveShadowMapSize = static_cast<int>(*ms);
      }
    }
  }

  RenderReport report;
  report.dimension = "3d";
  report.tick = static_cast<std::uint64_t>(std::max<int64_t>(0, frame.tick));
  report.drawCalls = sceneDrawCalls;
  report.entitiesRendered = renderedEntityCount;
  report.decalsRendered = decals.size();
  report.particleBatches = s.effects.batches().size();
  auto sky = s.sky.reportTyped();
  sky.builds = s.sky.builds();
  sky.textureBytes = s.sky.textureBytes();
  sky.maxMip = Sky3D::MaxMip;
  sky.ggxSamples = Sky3D::GgxSamples;
  report.sky = std::move(sky);
  report.postfx = postReport;
  report.passes = postPasses;
  report.targetBytes = postTargetBytes;
  report.maxTargetBytes = profile_.maxPostFxTargetBytes;
  report.smaa = runPostFx ? "1x-medium" : "off";
  report.bloomMips = (runPostFx && postReport.bloom) ? PostFX3D::BloomMips : 0;
  report.shadowMapSize = effectiveShadowMapSize;
  report.shadowTextureBytes = s.shadowPass.textureBytes();
  report.scenePipelineCount = forwardOutput.pipelineCount + s.shadowPass.pipelineCount();
  report.sceneMeshCount = s.meshes.size();
  report.dynamicMeshAllocations = s.dynamicMeshAllocations;
  report.sceneImageTextureCount = s.textures.size();
  report.camera = cam.camera;
  report.vertices = forwardOutput.triangles * 3;
  report.triangles = forwardOutput.triangles;
  report.particleBytes = s.effects.vertexBytes();
  report.decalDiagnostics = s.decals.diagnostics();
  report.meshBytes = s.meshBytes;
  report.texturePixels = s.texturePixels;
  report.imageGpuBytes = s.textureBytes;
  report.imageGpuByteBudget = profile_.maxTextureBytes;
  report.sceneTriangles = forwardOutput.triangles;
  report.shadowTriangles = shadowStats.triangles;
  report.sceneDrawCalls = sceneDrawCalls;
  report.shadowDrawCalls = shadowStats.drawCalls;
  report.fullscreenDrawCalls = fullscreenDrawCalls;
  report.totalDrawCalls =
      sceneDrawCalls + shadowStats.drawCalls + prepassOut.drawCalls + fullscreenDrawCalls;
  report.totalTriangles =
      forwardOutput.triangles + shadowStats.triangles + prepassOut.triangles + fullscreenDrawCalls;
  report.geometryCountScope = "scene, shadow and prepass geometry; fullscreen adds postFX, "
                              "GTAO, sky, final copy and visible HUD";
  report.shadowLayers = env.shadows.enabled ? s.shadowPass.shadowLayerCount() : 0;
  report.lights = int(scene.ambientCount[3]);
  report.width = s.size.width();
  report.height = s.size.height();
  report.pipeline = "linear-hdr-pbr";
  report.gpuSkinning = true;
  report.skinnedDraws = s.lastSkinnedDrawCount;
  report.skinnedSkeletons = s.lastSkinnedSkeletonCount;
  report.skinPaletteBytes = s.skinPaletteUsedBytes;
  report.instancedBatches = s.instancedBatches.size();
  report.instancedEntities = s.lastInstancedEntityCount;
  report.instanceBufferBytes = s.instanceBufferUsedBytes;
  report.gtaoEnabled = effectiveGtaoEnabled;
  report.gtaoTextureBytes = gtaoOut.textureBytes;
  report.renderCpuMs = (std::isfinite(renderCpuMs) && renderCpuMs >= 0.0) ? renderCpuMs : 0.0;
  report.gpuTimestampsSupported = gpuTimestampsSupported;
  report.gpuFrameMs = (std::isfinite(gpuFrameMs) && gpuFrameMs >= 0.0) ? gpuFrameMs : 0.0;
  return report;
}

} // namespace nodetool::game
