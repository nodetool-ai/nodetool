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
#include <QJsonDocument>
#include <QJsonObject>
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
#include <numbers>
#include <qfloat16.h>
#include <set>
#include <span>
#include <string_view>
#include <utility>
#include <vector>

namespace nodetool::game {
namespace {

static_assert(sizeof(Affine3x4) == 48);

constexpr std::size_t kInitialSkinPaletteBytes = 64ULL * 1024ULL;
constexpr std::size_t kMaxSkinPaletteBufferBytes = 16ULL * 1024ULL * 1024ULL;
constexpr std::size_t kNonSkinnedCursorSlot = std::numeric_limits<std::size_t>::max();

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

struct InstancedBatchKey {
  std::uintptr_t mesh = 0;
  std::array<std::uint32_t, 20> materialBits{};
  std::string base;
  std::string normal;
  std::string metallicRoughness;
  SceneSamplerKey3D baseSampler{};
  SceneSamplerKey3D normalSampler{};
  SceneSamplerKey3D metallicRoughnessSampler{};
  bool cast = true;
  bool mirrored = false;
  bool depthWrite = true;
  bool additive = false;

  auto operator<=>(const InstancedBatchKey &) const = default;
};

InstancedBatchKey makeInstancedBatchKey(const SceneDraw3D &draw) {
  InstancedBatchKey key;
  key.mesh = reinterpret_cast<std::uintptr_t>(draw.mesh);
  const auto packVec4 = [](const SceneVec4 &src, std::array<std::uint32_t, 20> &dst,
                           std::size_t offset) {
    for (std::size_t i = 0; i < 4; ++i) {
      dst[offset + i] = canonicalFloatBits(src[i]);
    }
  };
  packVec4(draw.material.baseColor, key.materialBits, 0);
  packVec4(draw.material.emissiveNormal, key.materialBits, 4);
  packVec4(draw.material.surface, key.materialBits, 8);
  packVec4(draw.material.flags, key.materialBits, 12);
  packVec4(draw.material.sampling, key.materialBits, 16);
  key.base = draw.base;
  key.normal = draw.normal;
  key.metallicRoughness = draw.metallicRoughness;
  key.baseSampler = makeSceneSamplerKey(draw.baseSampler);
  key.normalSampler = makeSceneSamplerKey(draw.normalSampler);
  key.metallicRoughnessSampler = makeSceneSamplerKey(draw.metallicRoughnessSampler);
  key.cast = draw.cast;
  key.mirrored = draw.mirrored;
  key.depthWrite = draw.depthWrite;
  key.additive = draw.additive;
  return key;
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

constexpr std::uint64_t kFnvOffsetBasis = 14695981039346656037ULL;
constexpr std::uint64_t kFnvPrime = 1099511628211ULL;

void hashMixU64(std::uint64_t &hash, std::uint64_t value) {
  hash ^= value;
  hash *= kFnvPrime;
}

void hashMixDouble(std::uint64_t &hash, double value) {
  const double canonical = (value == 0.0) ? 0.0 : value;
  hashMixU64(hash, std::bit_cast<std::uint64_t>(canonical));
}

void hashMixString(std::uint64_t &hash, std::string_view text) {
  hashMixU64(hash, text.size());
  for (const unsigned char ch : text) {
    hash ^= static_cast<std::uint64_t>(ch);
    hash *= kFnvPrime;
  }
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

std::optional<std::string> readEntityIdFromReadback(const QRhiReadbackResult &rb, bool yUp,
                                                    const std::vector<std::string> &entityIdTable,
                                                    int pixelX, int pixelY) {
  if (rb.data.isEmpty()) {
    return std::nullopt;
  }
  const int width = rb.pixelSize.width();
  const int height = rb.pixelSize.height();
  if (width <= 0 || height <= 0 || pixelX < 0 || pixelY < 0 || pixelX >= width ||
      pixelY >= height) {
    return std::nullopt;
  }
  const int texY = yUp ? (height - 1 - pixelY) : pixelY;
  const std::size_t totalBytes = static_cast<std::size_t>(rb.data.size());
  const std::size_t rowBytes = totalBytes / static_cast<std::size_t>(height);
  const std::size_t offset = static_cast<std::size_t>(texY) * rowBytes +
                             static_cast<std::size_t>(pixelX) * sizeof(std::uint32_t);
  if (offset + sizeof(std::uint32_t) > totalBytes) {
    return std::nullopt;
  }
  std::uint32_t index = 0;
  std::memcpy(&index, rb.data.constData() + offset, sizeof(std::uint32_t));
  if (index == 0 || index >= entityIdTable.size()) {
    return std::nullopt;
  }
  return entityIdTable[index];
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

void pushTriangle(std::vector<SceneVertex3D> &vertices, QVector3D a, QVector3D b, QVector3D c) {
  const auto n = QVector3D::normal(b - a, c - a);
  vertices.push_back({a.x(), a.y(), a.z(), n.x(), n.y(), n.z(), 0, 0});
  vertices.push_back({b.x(), b.y(), b.z(), n.x(), n.y(), n.z(), 0, 0});
  vertices.push_back({c.x(), c.y(), c.z(), n.x(), n.y(), n.z(), 0, 0});
}

std::vector<SceneVertex3D> buildPrimitiveMesh(const std::string &shape) {
  std::vector<SceneVertex3D> result;
  if (shape == "box") {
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
    const auto point = [&](int ring, int segment) {
      const float latitude =
          -std::numbers::pi_v<float> / 2 + std::numbers::pi_v<float> * ring / rings;
      const float longitude = 2 * std::numbers::pi_v<float> * segment / segments;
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
  std::vector<std::pair<std::uint64_t, const schema::NativeFrameEntity3D *>> order;
  order.reserve(entities.size());
  for (const auto &entity : frame.entities) {
    const auto it = frame.authoredOrder.find(entity.id);
    const std::uint64_t rank = (it != frame.authoredOrder.end() && it->second >= 0)
                                   ? static_cast<std::uint64_t>(it->second)
                                   : std::uint64_t(-1);
    order.emplace_back(rank, &entity);
  }
  std::stable_sort(order.begin(), order.end(),
                   [](const auto &a, const auto &b) { return a.first < b.first; });
  orderedEntities.clear();
  orderedEntities.reserve(order.size());
  for (const auto &entry : order) {
    orderedEntities.push_back(entry.second);
  }
}

} // namespace

struct Scene3D::PendingPickHolder {
  static constexpr std::size_t kMaxPendingPickReadbacks = 16;
  static constexpr std::size_t kMaxInFlightPickReadbacks = 64;

  struct Entry {
    QRhiReadbackResult result;
    bool yUp = false;
    int pixelX = 0;
    int pixelY = 0;
    std::vector<std::string> entityIdTable;
    std::function<void(std::optional<std::string>)> onResult;
    // Logical cancellation (result delivered or cancelled by reset/suspend).
    bool cancelled = false;
    // Physical QRhi completion (safe to destroy QRhiReadbackResult storage).
    bool qrhiCompleted = false;
  };

  QRhi *rhi = nullptr;
  // Shared ownership is required so QRhiReadbackResult::completed callbacks
  // capture a weak_ptr to their entry while the holder keeps QRhiReadbackResult
  // alive until physical GPU completion even after logical cancellation.
  std::vector<std::shared_ptr<Entry>> inFlight;

  PendingPickHolder() = default;
  PendingPickHolder(const PendingPickHolder &) = delete;
  PendingPickHolder &operator=(const PendingPickHolder &) = delete;
  PendingPickHolder(PendingPickHolder &&) = delete;
  PendingPickHolder &operator=(PendingPickHolder &&) = delete;

  ~PendingPickHolder() {
    const bool hasPhysicalInFlight = std::any_of(
        inFlight.begin(), inFlight.end(),
        [](const auto &entry) { return entry && !entry->qrhiCompleted; });
    if (hasPhysicalInFlight && rhi && !rhi->isRecordingFrame()) {
      rhi->finish();
    }
    for (auto &entry : inFlight) {
      if (entry && !entry->cancelled) {
        entry->cancelled = true;
        if (entry->onResult) {
          auto callback = std::move(entry->onResult);
          try {
            callback(std::nullopt);
          } catch (...) {
            std::fputs("Scene3D: suppressed exception in pick teardown "
                       "callback\n",
                       stderr);
          }
        }
      }
    }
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
  GtaoPass3D gtaoPass;
  ForwardPbrPass3D forwardPass;
  QRhiTexture *lastGtaoTexture = nullptr;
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
  std::vector<std::string> entityIdTable;
  std::vector<schema::NativeFrameEntity3D> filteredShadowEntityStorageScratch;
  std::vector<const schema::NativeFrameEntity3D *> shadowOrderedEntitiesScratch;
  std::uint64_t resourceGeneration = 0;

  // Render-thread-only skeletal animation evaluation state (R13 GPU skinning).
  // animationPool is declared after workspaces and cursors so worker threads
  // join before any scratch or cursor storage is destroyed.
  std::vector<AnimationWorkspace> animationWorkspaces;
  std::map<std::pair<std::string, std::size_t>, AnimationCursorState> animationCursors;
  std::map<const PreparedModel *, std::vector<QMatrix4x4>> restWorldCache;
  std::vector<AnimationEvalRequest> animationRequestsScratch;
  std::vector<Affine3x4> skinPaletteScratch;
  std::vector<std::uint8_t> skinPaletteUploadScratch;
  std::unique_ptr<WorkerPool> animationPool;

  struct LastRenderCache {
    QRhiCommandBuffer *cb = nullptr;
    FramePickSignature signature{};
    QMatrix4x4 viewProjection;
    bool prepassReady = false;
    bool valid = false;
  };
  LastRenderCache lastRenderCache;

  static void ensure(std::unique_ptr<State> &state, QRhi *device, int sampleCount,
                     bool matchSampleCount, const RenderProfile &activeProfile,
                     std::uint64_t &recreateCount) {
    if (!device) {
      throw Error("render", "Scene3D requires a valid QRhi device");
    }
    if (state && state->rhi == device &&
        (!matchSampleCount || state->outputSamples == sampleCount)) {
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
      if (!committed_ && guard_.get() != nullptr) {
        rollback();
      }
    }
    UploadTransaction(const UploadTransaction &) = delete;
    UploadTransaction &operator=(const UploadTransaction &) = delete;

    [[nodiscard]] QRhiResourceUpdateBatch *batch() const noexcept { return guard_.get(); }
    [[nodiscard]] QRhiResourceUpdateBatch *&batchRef() noexcept { return guard_.ref(); }

    void markDefaultsUploaded() noexcept { stagedDefaults_ = true; }
    void markEffectsPrepared() noexcept { stagedEffects_ = true; }
    void recordTexture(std::string id, std::size_t bytes, std::size_t pixels) {
      stagedTextures_.push_back({std::move(id), bytes, pixels});
    }
    void recordMesh(std::string key) { stagedMeshes_.push_back(std::move(key)); }

    void commitIfSubmitted() noexcept {
      if (guard_.get() == nullptr) {
        committed_ = true;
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
      for (const auto &key : stagedMeshes_) {
        if (auto it = state_.meshes.find(key); it != state_.meshes.end()) {
          state_.meshBytes -= it->second.bytes;
          if (it->second.dynamic) {
            state_.dynamicMeshBytes -= it->second.bytes;
            --state_.dynamicMeshCount;
          }
          state_.meshes.erase(it);
        }
      }
    }

    State &state_;
    ResourceUpdateBatchGuard guard_;
    bool committed_ = false;
    bool stagedDefaults_ = false;
    bool stagedEffects_ = false;
    std::vector<StagedTexture> stagedTextures_;
    std::vector<std::string> stagedMeshes_;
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
      std::array<qfloat16, 256> lookup;
      for (int i = 0; i < 256; ++i) {
        lookup[i] = qfloat16(srgbChannelToLinear(float(i) / 255));
      }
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

  bool clearDynamicMeshes() {
    bool erasedAny = false;
    for (auto entry = meshes.begin(); entry != meshes.end();) {
      if (entry->second.dynamic) {
        meshBytes -= entry->second.bytes;
        dynamicMeshBytes -= entry->second.bytes;
        --dynamicMeshCount;
        entry = meshes.erase(entry);
        erasedAny = true;
      } else {
        ++entry;
      }
    }
    if (erasedAny) {
      lastRenderCache = {};
      ++resourceGeneration;
    }
    return erasedAny;
  }

  bool evictOldestUnusedDynamicMesh() {
    auto victim = meshes.end();
    for (auto it = meshes.begin(); it != meshes.end(); ++it) {
      if (!it->second.dynamic || it->second.lastUsedFrame >= frameIndex) {
        continue;
      }
      if (victim == meshes.end() || it->second.lastUsedOrder < victim->second.lastUsedOrder) {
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
    lastRenderCache = {};
    ++resourceGeneration;
    return true;
  }

  bool trimDynamicMeshes() {
    bool evictedAny = false;
    while (dynamicMeshCount > profile.maxDynamicMeshEntries ||
           dynamicMeshBytes > profile.maxDynamicMeshBytes) {
      if (!evictOldestUnusedDynamicMesh()) {
        break;
      }
      evictedAny = true;
    }
    return evictedAny;
  }

  SceneMesh3D &mesh(const std::string &id, const std::vector<SceneVertex3D> &vertices,
                    const std::vector<std::uint32_t> &indices, UploadTransaction &tx) {
    auto found = meshes.find(id);
    if (found != meshes.end()) {
      return found->second;
    }
    const std::size_t bytes =
        vertices.size() * sizeof(SceneVertex3D) + indices.size() * sizeof(std::uint32_t);
    if (vertices.empty() || bytes > profile.maxMeshBytes) {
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
    result.vertices.reset(
        rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer,
                       static_cast<int>(vertices.size() * sizeof(SceneVertex3D))));
    if (!result.vertices->create()) {
      throw Error("render", "Scene vertex buffer allocation failed");
    }
    if (!indices.empty()) {
      result.indices.reset(
          rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::IndexBuffer,
                         static_cast<int>(indices.size() * sizeof(std::uint32_t))));
      if (!result.indices->create()) {
        throw Error("render", "Scene index buffer allocation failed");
      }
    }
    tx.recordMesh(id);
    auto *update = tx.batch();
    update->uploadStaticBuffer(result.vertices.get(), vertices.data());
    if (result.indices) {
      update->uploadStaticBuffer(result.indices.get(), indices.data());
    }
    QVector3D minimum(vertices.front().x, vertices.front().y, vertices.front().z);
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
    auto &inserted = meshes.emplace(id, std::move(result)).first->second;
    meshBytes += bytes;
    return inserted;
  }

  SceneMesh3D &skinnedMesh(const std::string &id, const std::vector<SceneVertex3D> &vertices,
                           const std::vector<SceneSkinVertex3D> &skinWeights,
                           const std::vector<std::uint32_t> &indices, UploadTransaction &tx) {
    auto found = meshes.find(id);
    if (found != meshes.end()) {
      return found->second;
    }
    const std::size_t bytes = vertices.size() * sizeof(SceneVertex3D) +
                              skinWeights.size() * sizeof(SceneSkinVertex3D) +
                              indices.size() * sizeof(std::uint32_t);
    if (vertices.empty() || skinWeights.size() != vertices.size() ||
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
    result.vertices.reset(
        rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer,
                       static_cast<int>(vertices.size() * sizeof(SceneVertex3D))));
    result.skinWeights.reset(
        rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer,
                       static_cast<int>(skinWeights.size() * sizeof(SceneSkinVertex3D))));
    if (!result.vertices->create() || !result.skinWeights->create()) {
      throw Error("render", "Scene skinned vertex buffer allocation failed");
    }
    if (!indices.empty()) {
      result.indices.reset(
          rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::IndexBuffer,
                         static_cast<int>(indices.size() * sizeof(std::uint32_t))));
      if (!result.indices->create()) {
        throw Error("render", "Scene index buffer allocation failed");
      }
    }
    tx.recordMesh(id);
    auto *update = tx.batch();
    update->uploadStaticBuffer(result.vertices.get(), vertices.data());
    update->uploadStaticBuffer(result.skinWeights.get(), skinWeights.data());
    if (result.indices) {
      update->uploadStaticBuffer(result.indices.get(), indices.data());
    }
    QVector3D minimum(vertices.front().x, vertices.front().y, vertices.front().z);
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
    auto &inserted = meshes.emplace(id, std::move(result)).first->second;
    meshBytes += bytes;
    return inserted;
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
    skinPaletteBuffer = std::move(next);
    skinPaletteCapacity = newCapacity;
    if (replacing) {
      forwardPass.invalidatePipelinesAndBindings();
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

    for (auto &draw : draws) {
      draw.instanced = false;
    }
    const bool instancingSupported = rhi != nullptr && (rhi->backend() == QRhi::Null ||
                                                        rhi->isFeatureSupported(QRhi::Instancing));
    if (!instancingSupported || draws.size() < 2) {
      return;
    }

    struct Group {
      std::vector<std::size_t> drawIndices;
    };
    std::vector<Group> groups;
    std::map<InstancedBatchKey, std::size_t> keyToGroup;

    for (std::size_t i = 0; i < draws.size(); ++i) {
      const auto &draw = draws[i];
      if (!draw.mesh || draw.mesh->dynamic ||
          (draw.mesh->indexCount <= 0 && draw.mesh->vertexCount <= 0) || draw.skinned ||
          draw.decal || draw.cameraRelative || draw.additive || !draw.depthWrite ||
          draw.material.surface[3] >= 1.5F) {
        continue;
      }
      auto key = makeInstancedBatchKey(draw);
      auto [it, inserted] = keyToGroup.emplace(std::move(key), groups.size());
      if (inserted) {
        groups.emplace_back();
      }
      groups[it->second].drawIndices.push_back(i);
    }

    std::vector<bool> instancedEntitiesSeen(entityIdTable.size(), false);
    for (const auto &group : groups) {
      if (group.drawIndices.size() < 2) {
        continue;
      }
      const std::size_t batchBytes = group.drawIndices.size() * sizeof(SceneInstanceData3D);
      const std::size_t currentBytes = instanceUploadScratch.size() * sizeof(SceneInstanceData3D);
      if (batchBytes > kMaxInstanceBufferBytes ||
          currentBytes > kMaxInstanceBufferBytes - batchBytes) {
        continue;
      }
      SceneInstancedBatch3D batch;
      batch.representativeDraw = group.drawIndices.front();
      batch.instanceOffsetBytes = static_cast<quint32>(currentBytes);
      batch.instanceCount = static_cast<quint32>(group.drawIndices.size());
      batch.cast = draws[batch.representativeDraw].cast;

      for (const std::size_t drawIdx : group.drawIndices) {
        auto &draw = draws[drawIdx];
        draw.instanced = true;
        instanceUploadScratch.push_back(SceneInstanceData3D{draw.material.model});
        if (draw.entityPickId > 0 && draw.entityPickId < instancedEntitiesSeen.size() &&
            !instancedEntitiesSeen[draw.entityPickId]) {
          instancedEntitiesSeen[draw.entityPickId] = true;
          ++lastInstancedEntityCount;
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

  const std::vector<QMatrix4x4> &restNodeWorlds(const PreparedModel &model) {
    if (auto found = restWorldCache.find(&model); found != restWorldCache.end()) {
      return found->second;
    }
    return restWorldCache.emplace(&model, computeRestWorldMatrices(model)).first->second;
  }

  SceneMesh3D &dynamicMesh(const std::string &key, const std::vector<SceneVertex3D> &vertices,
                           const std::vector<std::uint32_t> &indices, UploadTransaction &tx) {
    auto *updates = tx.batch();
    const auto bytes =
        vertices.size() * sizeof(SceneVertex3D) + indices.size() * sizeof(std::uint32_t);
    auto found = meshes.find(key);
    if (found != meshes.end() && (found->second.vertexCount != static_cast<int>(vertices.size()) ||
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
      if (vertices.empty() || bytes > profile.maxMeshBytes ||
          bytes > profile.maxDynamicMeshBytes) {
        throw Error("resource_limit", "Scene dynamic mesh budget exceeded");
      }
      while (meshBytes > profile.maxMeshBytes - bytes ||
             dynamicMeshCount >= profile.maxDynamicMeshEntries ||
             dynamicMeshBytes > profile.maxDynamicMeshBytes - bytes) {
        if (!evictOldestUnusedDynamicMesh()) {
          break;
        }
      }
      if (meshBytes > profile.maxMeshBytes - bytes ||
          dynamicMeshCount >= profile.maxDynamicMeshEntries ||
          dynamicMeshBytes > profile.maxDynamicMeshBytes - bytes) {
        throw Error("resource_limit", "Scene dynamic mesh budget exceeded");
      }
      SceneMesh3D result;
      result.vertexCount = static_cast<int>(vertices.size());
      result.indexCount = static_cast<int>(indices.size());
      result.bytes = bytes;
      result.dynamic = true;
      result.vertices.reset(
          rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::VertexBuffer,
                         static_cast<int>(vertices.size() * sizeof(SceneVertex3D))));
      if (!result.vertices->create()) {
        throw Error("render", "Scene dynamic vertex allocation failed");
      }
      if (!indices.empty()) {
        result.indices.reset(
            rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::IndexBuffer,
                           static_cast<int>(indices.size() * sizeof(std::uint32_t))));
        if (!result.indices->create()) {
          throw Error("render", "Scene dynamic index allocation failed");
        }
      }
      tx.recordMesh(key);
      if (result.indices) {
        updates->uploadStaticBuffer(result.indices.get(), indices.data());
      }
      found = meshes.emplace(key, std::move(result)).first;
      meshBytes += bytes;
      dynamicMeshBytes += bytes;
      ++dynamicMeshCount;
      ++dynamicMeshAllocations;
    }
    found->second.lastUsedFrame = frameIndex;
    found->second.lastUsedOrder = ++dynamicAccessOrder;
    updates->updateDynamicBuffer(found->second.vertices.get(), 0,
                                 static_cast<int>(vertices.size() * sizeof(SceneVertex3D)),
                                 vertices.data());
    QVector3D minimum(vertices.front().x, vertices.front().y, vertices.front().z);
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
    shadowPass.initialize(rhi);
    outputSamples = sampleCount;
  }

  void resize(QSize outputDimensions, QSize internalRenderDimensions) {
    if (size != outputDimensions) {
      copyPipeline.reset();
      hudPipeline.reset();
      copyBindings.reset();
      hudBindings.reset();
      hud.reset(rhi->newTexture(QRhiTexture::RGBA8, outputDimensions));
      if (!hud->create()) {
        throw Error("render", "Scene HDR target allocation failed");
      }
      size = outputDimensions;
    }
    if (renderSize != internalRenderDimensions) {
      forwardPass.resize(rhi, internalRenderDimensions);
      copiedTexture = nullptr;
      renderSize = internalRenderDimensions;
    }
  }

  void syncAssetCaches(const std::shared_ptr<const SceneModels3D> &newModels,
                       const std::shared_ptr<const RenderImages> &newImages,
                       const schema::NativeGame3dDocument &document,
                       const schema::NativeFrame3D &frame, UploadTransaction &tx,
                       bool advanceFrame = true) {
    if (models != newModels || images != newImages) {
      forwardPass.invalidatePipelinesAndBindings();
      shadowPass.invalidateBindings();
      prepass.invalidateBindings();
      lastRenderCache = {};
      ++resourceGeneration;
      draws.clear();
      meshes.clear();
      instancedBatches.clear();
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
      restWorldCache.clear();
      animationCursors.clear();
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
    QImage white(1, 1, QImage::Format_RGBA8888);
    white.fill(Qt::white);
    texture("white", white, false, tx);
    QImage normalImg(1, 1, QImage::Format_RGBA8888);
    normalImg.fill(QColor(128, 128, 255));
    texture("normal", normalImg, false, tx);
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
    QFile provenance(":/game/native-dfg.json");
    if (!provenance.open(QIODevice::ReadOnly)) {
      throw Error("render", "DFG material integration provenance is unavailable");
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

  void appendDraw(SceneMesh3D &gpuMesh, MaterialUniform3D matUniform, const ModelMaterial &source,
                  const std::string &asset, const QMatrix4x4 &view, UploadTransaction &tx,
                  bool cast, bool decal = false, std::string entityId = {},
                  std::uint32_t entityPickId = 0, bool skinned = false,
                  quint32 skinPaletteOffset = 0) {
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
    draw.skinned = skinned;
    draw.skinPaletteOffset = skinPaletteOffset;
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
        texture(draw.base, decodeImage(image), true, tx);
      }
    }
    if (source.normalImage >= 0) {
      const auto &image = models->at(asset)->images.at(source.normalImage);
      if (!imageKeys.contains(&image)) {
        imageKeys[&image] = assetDigest(image.bytes);
      }
      draw.normal = imageKeys.at(&image) + ":linear";
      if (!textures.contains(draw.normal)) {
        texture(draw.normal, decodeImage(image), false, tx);
      }
    }
    if (source.metallicRoughnessImage >= 0) {
      const auto &image = models->at(asset)->images.at(source.metallicRoughnessImage);
      if (!imageKeys.contains(&image)) {
        imageKeys[&image] = assetDigest(image.bytes);
      }
      draw.metallicRoughness = imageKeys.at(&image) + ":linear";
      if (!textures.contains(draw.metallicRoughness)) {
        texture(draw.metallicRoughness, decodeImage(image), false, tx);
      }
    }
    draw.depth = -view.map(draw.material.model.map(gpuMesh.center)).z();
    draw.uniform = static_cast<int>(draws.size());
    draws.push_back(std::move(draw));
  }

  std::size_t
  collectEntityDraws(const schema::NativeFrame3D &frame,
                     const std::vector<const schema::NativeFrameEntity3D *> &orderedEntities,
                     const DecalTransforms3D &world, const QMatrix4x4 &view,
                     UploadTransaction &tx) {
    draws.clear();
    entityIdTable.clear();
    entityIdTable.emplace_back(); // 0 = background / sky
    lastSkinnedDrawCount = 0;
    lastSkinnedSkeletonCount = 0;
    skinPaletteUsedBytes = 0;
    std::size_t renderedEntityCount = 0;

    struct SkinSlotInfo {
      std::size_t paletteOffset = 0;
      std::size_t jointCount = 0;
      quint32 gpuByteOffset = 0;
      bool gpuSkinned = false;
    };
    struct PreparedModelEntry {
      const PreparedModel *model = nullptr;
      std::vector<bool> selectedNodes;
    };

    std::vector<PreparedModelEntry> modelEntries(orderedEntities.size());
    std::map<std::pair<std::string, std::size_t>, SkinSlotInfo> skinSlots;
    animationRequestsScratch.clear();
    std::size_t totalScratchJoints = 0;
    std::size_t alignedSkinOffset = 0;

    // Pass 1: validate prepared models and collect all visible skinning jobs
    // for a single parallel AnimationSystem::evaluateBatch() dispatch.
    for (std::size_t entityIdx = 0; entityIdx < orderedEntities.size(); ++entityIdx) {
      const auto &entity = *orderedEntities[entityIdx];
      if (!entity.visual.has_value()) {
        continue;
      }
      const auto *vis = std::get_if<schema::NativeFrameEntity3DVisualModel>(&*entity.visual);
      if (!vis) {
        continue;
      }
      const auto &id = vis->assetId;
      if (!models || !models->contains(id)) {
        throw Error("asset", "Scene model is not prepared: " + id);
      }
      const auto &model = *models->at(id);
      auto &entry = modelEntries[entityIdx];
      entry.model = &model;
      entry.selectedNodes = selectedModelNodes(model);

      const auto animationIndex =
          static_cast<std::size_t>(std::max<int64_t>(0, vis->animation.value_or(0)));
      const double animationTime =
          vis->animationTime.value_or(static_cast<double>(frame.tick) / 60.0);
      const bool animationLoop = vis->animationLoop.value_or(true);

      for (std::size_t nodeIndex = 0; nodeIndex < model.nodes.size(); ++nodeIndex) {
        const auto &node = model.nodes[nodeIndex];
        if (!entry.selectedNodes[nodeIndex] || node.mesh < 0 || node.skin < 0) {
          continue;
        }
        const auto skinIndex = static_cast<std::size_t>(node.skin);
        if (skinIndex >= model.skins.size() || model.skins[skinIndex].joints.empty()) {
          continue;
        }
        const auto slotKey = std::make_pair(entity.id, skinIndex);
        if (skinSlots.contains(slotKey)) {
          continue;
        }
        const std::size_t jointCount = model.skins[skinIndex].joints.size();
        const bool gpuSkinned = jointCount <= kMaxGpuJoints;
        SkinSlotInfo info;
        info.paletteOffset = totalScratchJoints;
        info.jointCount = jointCount;
        info.gpuSkinned = gpuSkinned;
        if (gpuSkinned) {
          info.gpuByteOffset = static_cast<quint32>(alignedSkinOffset);
          const int slotBytes = static_cast<int>(jointCount * sizeof(Affine3x4));
          alignedSkinOffset += static_cast<std::size_t>(rhi->ubufAligned(slotBytes));
        }
        totalScratchJoints += jointCount;
        skinSlots.emplace(slotKey, info);

        auto &cursor = animationCursors[slotKey];
        AnimationEvalRequest req;
        req.model = &model;
        req.skinIndex = skinIndex;
        req.clipIndex = animationIndex;
        req.time = animationTime;
        req.loop = animationLoop;
        req.cursor = &cursor;
        req.paletteOffset = info.paletteOffset;
        req.paletteCount = jointCount;
        req.visible = true;
        animationRequestsScratch.push_back(req);
      }
    }

    if (!animationRequestsScratch.empty()) {
      skinPaletteScratch.resize(totalScratchJoints);
      const auto batchResult = AnimationSystem::evaluateBatch(
          animationRequestsScratch, skinPaletteScratch, animationWorkspaces, animationPool.get());
      lastSkinnedSkeletonCount = batchResult.evaluated;

      if (alignedSkinOffset > 0) {
        ensureSkinPaletteBuffer(alignedSkinOffset + kSkinPaletteBlockBytes);
        skinPaletteUploadScratch.resize(alignedSkinOffset);
        for (const auto &[key, slot] : skinSlots) {
          if (!slot.gpuSkinned) {
            continue;
          }
          std::memcpy(skinPaletteUploadScratch.data() + slot.gpuByteOffset,
                      skinPaletteScratch.data() + slot.paletteOffset,
                      slot.jointCount * sizeof(Affine3x4));
        }
        tx.batch()->updateDynamicBuffer(skinPaletteBuffer.get(), 0,
                                        static_cast<int>(alignedSkinOffset),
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
      const auto transform = world.at(entity.id);
      if (const auto *prim = std::get_if<schema::NativeGameVisualPrimitive>(&*entity.visual)) {
        const auto pickId = static_cast<std::uint32_t>(entityIdTable.size());
        entityIdTable.push_back(entity.id);
        const std::string shape(schema::toJsonString(prim->shape));
        const auto data = buildPrimitiveMesh(shape);
        auto &gpu = mesh("primitive:" + shape, data, {}, tx);
        auto m = transform;
        m.scale(vector(prim->size));
        const auto mat = ForwardPbrPass3D::buildPrimitiveMaterial(*prim);
        appendDraw(
            gpu, ForwardPbrPass3D::buildMaterialUniform(mat, m, prim->receiveShadow.value_or(true)),
            mat, "", view, tx, prim->castShadow.value_or(true), false, entity.id, pickId);
        draws.back().depthWrite = true;
        ++renderedEntityCount;
      } else if (const auto *vis =
                     std::get_if<schema::NativeFrameEntity3DVisualModel>(&*entity.visual)) {
        const auto &id = vis->assetId;
        const auto &entry = modelEntries[entityIdx];
        const auto &model = *entry.model;
        const auto animationIndex =
            static_cast<std::size_t>(std::max<int64_t>(0, vis->animation.value_or(0)));
        const double animationTime =
            vis->animationTime.value_or(static_cast<double>(frame.tick) / 60.0);
        const bool animationLoop = vis->animationLoop.value_or(true);
        const bool hasActiveAnimation = animationIndex < model.animations.size();
        const std::vector<QMatrix4x4> *restWorlds =
            hasActiveAnimation ? nullptr : &restNodeWorlds(model);

        std::uint32_t pickId = 0;
        bool drewAny = false;
        for (std::size_t nodeIndex = 0; nodeIndex < model.nodes.size(); ++nodeIndex) {
          const auto &node = model.nodes[nodeIndex];
          if (!entry.selectedNodes[nodeIndex] || node.mesh < 0) {
            continue;
          }
          const bool hasValidSkin =
              node.skin >= 0 && static_cast<std::size_t>(node.skin) < model.skins.size() &&
              !model.skins[static_cast<std::size_t>(node.skin)].joints.empty();

          QMatrix4x4 drawModelMatrix = transform;
          if (!hasValidSkin) {
            QMatrix4x4 nodeMatrix;
            if (hasActiveAnimation) {
              if (animationWorkspaces.empty()) {
                animationWorkspaces.resize(1);
              }
              auto &cursor = animationCursors[std::make_pair(entity.id, kNonSkinnedCursorSlot)];
              AnimationEvalRequest nodeReq;
              nodeReq.model = &model;
              nodeReq.clipIndex = animationIndex;
              nodeReq.time = animationTime;
              nodeReq.loop = animationLoop;
              nodeReq.cursor = &cursor;
              const Affine3x4 worldAffine = AnimationSystem::evaluateJointWorld(
                  model, nodeReq, static_cast<int>(nodeIndex), animationWorkspaces[0]);
              nodeMatrix = matrixFromAffine(worldAffine);
            } else {
              nodeMatrix = restWorlds->at(nodeIndex);
            }
            drawModelMatrix = transform * nodeMatrix;
          }

          const auto &primitives = model.meshes.at(node.mesh);
          for (std::size_t i = 0; i < primitives.size(); ++i) {
            const auto &source = primitives[i];
            SceneMesh3D *gpu = nullptr;
            bool isGpuSkinned = false;
            quint32 skinPaletteOffset = 0;

            if (!hasValidSkin) {
              const auto key = id + ":" + std::to_string(node.mesh) + ":" + std::to_string(i);
              if (meshes.contains(key)) {
                gpu = &meshes.at(key);
              } else {
                std::vector<SceneVertex3D> vertices;
                vertices.reserve(source.vertices.size());
                for (const auto &v : source.vertices) {
                  vertices.push_back({v.position[0], v.position[1], v.position[2], v.normal[0],
                                      v.normal[1], v.normal[2], v.uv[0], v.uv[1], v.color[0],
                                      v.color[1], v.color[2], v.color[3]});
                }
                gpu = &mesh(key, vertices, source.indices, tx);
              }
            } else {
              const auto skinIndex = static_cast<std::size_t>(node.skin);
              const auto &slot = skinSlots.at(std::make_pair(entity.id, skinIndex));
              if (slot.gpuSkinned) {
                isGpuSkinned = true;
                skinPaletteOffset = slot.gpuByteOffset;
                const auto key = "skinned:" + id + ":" + std::to_string(node.mesh) + ":" +
                                 std::to_string(i) + ":" + std::to_string(skinIndex);
                if (meshes.contains(key)) {
                  gpu = &meshes.at(key);
                } else {
                  const std::size_t maxJoint = slot.jointCount - 1;
                  std::vector<SceneVertex3D> vertices;
                  std::vector<SceneSkinVertex3D> skinWeights;
                  vertices.reserve(source.vertices.size());
                  skinWeights.reserve(source.vertices.size());
                  for (const auto &v : source.vertices) {
                    vertices.push_back({v.position[0], v.position[1], v.position[2], v.normal[0],
                                        v.normal[1], v.normal[2], v.uv[0], v.uv[1], v.color[0],
                                        v.color[1], v.color[2], v.color[3]});
                    std::array<float, 4> jIdx{};
                    std::array<float, 4> jWeight{};
                    float weightSum = 0.0F;
                    for (int k = 0; k < 4; ++k) {
                      const float w = (std::isfinite(v.weights[k]) && v.weights[k] > 0.0F)
                                          ? v.weights[k]
                                          : 0.0F;
                      jWeight[k] = w;
                      weightSum += w;
                      jIdx[k] =
                          w > 0.0F
                              ? static_cast<float>(std::min<std::size_t>(v.joints[k], maxJoint))
                              : 0.0F;
                    }
                    if (weightSum > 1e-6F) {
                      for (int k = 0; k < 4; ++k) {
                        jWeight[k] /= weightSum;
                      }
                    } else {
                      jIdx = {0.0F, 0.0F, 0.0F, 0.0F};
                      jWeight = {1.0F, 0.0F, 0.0F, 0.0F};
                    }
                    skinWeights.push_back({jIdx[0], jIdx[1], jIdx[2], jIdx[3], jWeight[0],
                                           jWeight[1], jWeight[2], jWeight[3]});
                  }
                  gpu = &skinnedMesh(key, vertices, skinWeights, source.indices, tx);
                }
              } else {
                const std::span<const Affine3x4> palette(
                    skinPaletteScratch.data() + slot.paletteOffset, slot.jointCount);
                std::vector<SceneVertex3D> vertices;
                vertices.reserve(source.vertices.size());
                for (const auto &v : source.vertices) {
                  vertices.push_back(skinVertexCpuFallback(v, palette));
                }
                gpu = &dynamicMesh("dynamic:skin:" + entity.id + ":" + std::to_string(nodeIndex) +
                                       ":" + std::to_string(i),
                                   vertices, source.indices, tx);
              }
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
                       ForwardPbrPass3D::buildMaterialUniform(mat, drawModelMatrix,
                                                              vis->receiveShadow.value_or(true)),
                       mat, id, view, tx, vis->castShadow.value_or(true), false, entity.id, pickId,
                       isGpuSkinned, skinPaletteOffset);
            draws.back().cameraRelative = vis->cameraRelative.value_or(false);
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
    }
    return renderedEntityCount;
  }

  void copyFinalAndHud(QRhiCommandBuffer *cb, QRhiRenderTarget *output, QRhiTexture *source,
                       ResourceUpdateBatchGuard *overlayUpdates = nullptr,
                       bool drawEditorOverlay = false) {
    // Bindings change when the post-processing target chain changes.
    if (copiedTexture != source || !copyBindings || !hudBindings) {
      std::unique_ptr<QRhiShaderResourceBindings> nextCopyBindings(
          rhi->newShaderResourceBindings());
      nextCopyBindings->setBindings(
          {QRhiShaderResourceBinding::uniformBuffer(
               0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage,
               copyBuffer.get()),
           QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage,
                                                     source, clampSampler.get())});
      std::unique_ptr<QRhiShaderResourceBindings> nextHudBindings(
          rhi->newShaderResourceBindings());
      nextHudBindings->setBindings(
          {QRhiShaderResourceBinding::uniformBuffer(
               0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage,
               copyBuffer.get()),
           QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage,
                                                     hud.get(), clampSampler.get())});
      if (!nextCopyBindings->create() || !nextHudBindings->create()) {
        throw Error("render", "Scene final bindings creation failed");
      }
      copyPipeline.reset();
      hudPipeline.reset();
      copyBindings = std::move(nextCopyBindings);
      hudBindings = std::move(nextHudBindings);
      copiedTexture = source;
    }
    const auto create = [&](std::unique_ptr<QRhiGraphicsPipeline> &p,
                            QRhiShaderResourceBindings *bindings, bool blend) {
      if (p) {
        return;
      }
      std::unique_ptr<QRhiGraphicsPipeline> next(rhi->newGraphicsPipeline());
      next->setTopology(QRhiGraphicsPipeline::Triangles);
      next->setSampleCount(output->sampleCount());
      next->setShaderStages(
          {{QRhiShaderStage::Vertex, loadSceneShader(":/game/shaders/scene_copy.vert.qsb")},
           {QRhiShaderStage::Fragment,
            loadSceneShader(blend ? ":/game/shaders/scene_hud.frag.qsb"
                                  : ":/game/shaders/scene_copy.frag.qsb")}});
      next->setShaderResourceBindings(bindings);
      next->setRenderPassDescriptor(output->renderPassDescriptor());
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
    create(copyPipeline, copyBindings.get(), false);
    create(hudPipeline, hudBindings.get(), true);
    cb->beginPass(output, Qt::black, {1, 0}, overlayUpdates ? overlayUpdates->take() : nullptr);
    cb->setGraphicsPipeline(copyPipeline.get());
    cb->setViewport({0, 0, float(size.width()), float(size.height())});
    cb->setShaderResources(copyBindings.get());
    cb->draw(3);
    if (drawEditorOverlay) {
      editorOverlayPass.recordDraw(cb, size);
    }
    cb->setGraphicsPipeline(hudPipeline.get());
    cb->setViewport({0, 0, float(size.width()), float(size.height())});
    cb->setShaderResources(hudBindings.get());
    cb->draw(3);
    cb->endPass();
  }
};

Scene3D::Scene3D() : pendingPicks_(std::make_shared<PendingPickHolder>()) {}
Scene3D::~Scene3D() = default;

void Scene3D::cancelPendingPicks(bool flushRhiIfIdle) noexcept {
  if (!pendingPicks_) {
    return;
  }
  auto &inFlight = pendingPicks_->inFlight;
  for (auto &entry : inFlight) {
    if (entry && !entry->cancelled) {
      entry->cancelled = true;
      if (entry->onResult) {
        auto callback = std::move(entry->onResult);
        try {
          callback(std::nullopt);
        } catch (...) {
          std::fputs("Scene3D: suppressed exception in pick reset callback\n", stderr);
        }
      }
    }
  }
  if (flushRhiIfIdle && pendingPicks_->rhi && !pendingPicks_->rhi->isRecordingFrame()) {
    const bool hasPhysicalInFlight = std::any_of(
        inFlight.begin(), inFlight.end(),
        [](const auto &entry) { return entry && !entry->qrhiCompleted; });
    if (hasPhysicalInFlight) {
      pendingPicks_->rhi->finish();
    }
  }
  std::erase_if(inFlight, [](const auto &entry) { return !entry || entry->qrhiCompleted; });
  if (flushRhiIfIdle && inFlight.empty()) {
    pendingPicks_->rhi = nullptr;
  }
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
  if (state_) {
    state_->profile = profile_;
    state_->lastRenderCache = {};
    ++state_->resourceGeneration;
    if (state_->trimDynamicMeshes()) {
      state_->draws.clear();
      state_->instancedBatches.clear();
    }
    if (state_->rhi != nullptr) {
      if (state_->textureBytes > profile_.maxTextureBytes ||
          state_->texturePixels > profile_.maxTexturePixels) {
        state_->forwardPass.invalidatePipelinesAndBindings();
        state_->shadowPass.invalidateBindings();
        state_->prepass.invalidateBindings();
        state_->textures.clear();
        state_->imageKeys.clear();
        state_->textureBytes = 0;
        state_->texturePixels = 0;
      }
      if (state_->meshBytes > profile_.maxMeshBytes) {
        state_->forwardPass.invalidatePipelinesAndBindings();
        state_->shadowPass.invalidateBindings();
        state_->prepass.invalidateBindings();
        state_->draws.clear();
        state_->instancedBatches.clear();
        state_->meshes.clear();
        state_->meshBytes = 0;
        state_->dynamicMeshBytes = 0;
        state_->dynamicMeshCount = 0;
        state_->dynamicCacheScope.reset();
      }
      if (!profile_.postProcessingEnabled || !profile_.smaaEnabled) {
        state_->post.reset();
        state_->copiedTexture = nullptr;
      }
      if (!profile_.gtaoAllowed) {
        state_->gtaoPass.reset();
        state_->lastGtaoTexture = nullptr;
        state_->forwardPass.invalidatePipelinesAndBindings();
      }
      if (!profile_.shadowsEnabled && state_->shadowPass.shadowLayerCount() > 0) {
        state_->shadowPass.initialize(state_->rhi);
        state_->forwardPass.invalidatePipelinesAndBindings();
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
  state_.reset();
  dynamicResolution_.reset();
}

void Scene3D::clearTransientPresentationState() {
  cancelPendingPicks(false);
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
  if (!rhi || viewportSize.width() <= 0 || viewportSize.height() <= 0) {
    return std::nullopt;
  }
  State::ensure(state_, rhi, 1, false, profile_, gpuRecreateCount_);
  auto &s = *state_;
  s.lastRenderCache.valid = false;
  s.lastRenderCache.prepassReady = false;

  QRhiCommandBuffer *cb = nullptr;
  if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess) {
    throw Error("render", "Prepass offscreen frame begin failed");
  }
  try {
    State::UploadTransaction tx(s, rhi->nextResourceUpdateBatch());
    s.syncAssetCaches(models, images, document, frame, tx, false);

    const auto camera = resolveCamera3D(document, frame);
    const auto eye = vector(camera.position);
    const auto destination = vector(camera.target);
    const auto up = camera.up.has_value() ? vector(*camera.up) : QVector3D(0, 1, 0);
    QMatrix4x4 view, projection;
    view.lookAt(eye, destination, up);
    const float near = static_cast<float>(camera.near.value_or(.05));
    const float far = static_cast<float>(camera.far.value_or(10000.0));
    projection.perspective(static_cast<float>(camera.fov),
                           float(viewportSize.width()) / std::max(1, viewportSize.height()), near,
                           far);
    const QMatrix4x4 viewProjection = rhi->clipSpaceCorrMatrix() * projection * view;

    DecalTransforms3D world;
    std::vector<const schema::NativeFrameEntity3D *> orderedEntities;
    resolveWorldTransformsAndOrder(frame, world, orderedEntities);
    (void)s.collectEntityDraws(frame, orderedEntities, world, view, tx);

    PrepassInput3D prepassInput;
    prepassInput.rhi = rhi;
    prepassInput.cb = cb;
    prepassInput.size = viewportSize;
    prepassInput.viewProjection = viewProjection;
    prepassInput.skinPaletteBuffer = s.skinPaletteBuffer.get();
    prepassInput.textures = &s.textures;
    prepassInput.samplers = &s.samplers;
    prepassInput.draws = &s.draws;
    prepassInput.entityIdTable = &s.entityIdTable;
    prepassInput.requestReadback = true;
    (void)s.prepass.execute(prepassInput, tx.batchRef());
    tx.commitIfSubmitted();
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

void Scene3D::requestPickInFrame(QRhi *rhi, QRhiCommandBuffer *cb, QSize viewportSize,
                                 const schema::NativeGame3dDocument &document,
                                 const schema::NativeFrame3D &frame,
                                 const std::shared_ptr<const SceneModels3D> &models,
                                 const std::shared_ptr<const RenderImages> &images, int pixelX,
                                 int pixelY,
                                 std::function<void(std::optional<std::string>)> onResult) {
  if (!rhi || !cb || viewportSize.width() <= 0 || viewportSize.height() <= 0) {
    if (onResult) {
      onResult(std::nullopt);
    }
    return;
  }
  State::ensure(state_, rhi, 1, false, profile_, gpuRecreateCount_);
  auto &s = *state_;

  // Prune physically completed async readbacks before queueing a new one.
  pendingPicks_->rhi = rhi;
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
  const auto signature = computeFramePickSignature(document, frame, camera, models.get(),
                                                   images.get(), viewportSize, s.resourceGeneration);
  const bool canReuseRenderedDraws = s.lastRenderCache.valid && s.lastRenderCache.cb == cb &&
                                     s.lastRenderCache.signature == signature;

  QRhiTexture *entityIdTexture = nullptr;
  if (canReuseRenderedDraws && s.lastRenderCache.prepassReady &&
      s.prepass.entityIdTexture() != nullptr &&
      s.prepass.entityIdTexture()->pixelSize() == viewportSize) {
    entityIdTexture = s.prepass.entityIdTexture();
  } else {
    State::UploadTransaction tx(s, rhi->nextResourceUpdateBatch());
    QMatrix4x4 viewProjection;
    if (canReuseRenderedDraws) {
      viewProjection = s.lastRenderCache.viewProjection;
    } else {
      s.lastRenderCache.valid = false;
      s.lastRenderCache.prepassReady = false;
      s.syncAssetCaches(models, images, document, frame, tx, false);

      const auto eye = vector(camera.position);
      const auto destination = vector(camera.target);
      const auto up = camera.up.has_value() ? vector(*camera.up) : QVector3D(0, 1, 0);
      QMatrix4x4 view, projection;
      view.lookAt(eye, destination, up);
      const float near = static_cast<float>(camera.near.value_or(.05));
      const float far = static_cast<float>(camera.far.value_or(10000.0));
      projection.perspective(static_cast<float>(camera.fov),
                             float(viewportSize.width()) / std::max(1, viewportSize.height()), near,
                             far);
      viewProjection = rhi->clipSpaceCorrMatrix() * projection * view;

      DecalTransforms3D world;
      std::vector<const schema::NativeFrameEntity3D *> orderedEntities;
      resolveWorldTransformsAndOrder(frame, world, orderedEntities);
      (void)s.collectEntityDraws(frame, orderedEntities, world, view, tx);
    }

    PrepassInput3D prepassInput;
    prepassInput.rhi = rhi;
    prepassInput.cb = cb;
    prepassInput.size = viewportSize;
    prepassInput.viewProjection = viewProjection;
    prepassInput.skinPaletteBuffer = s.skinPaletteBuffer.get();
    prepassInput.textures = &s.textures;
    prepassInput.samplers = &s.samplers;
    prepassInput.draws = &s.draws;
    prepassInput.entityIdTable = &s.entityIdTable;
    prepassInput.requestReadback = false;
    const auto prepassOut = s.prepass.execute(prepassInput, tx.batchRef());
    tx.commitIfSubmitted();
    entityIdTexture = prepassOut.entityIdTexture;
    if (canReuseRenderedDraws && entityIdTexture != nullptr) {
      s.lastRenderCache.prepassReady = true;
    }
  }
  if (!entityIdTexture) {
    if (onResult) {
      onResult(std::nullopt);
    }
    return;
  }

  auto entry = std::make_shared<PendingPickHolder::Entry>();
  entry->yUp = rhi->isYUpInFramebuffer();
  entry->pixelX = pixelX;
  entry->pixelY = pixelY;
  entry->entityIdTable = s.entityIdTable;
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
    if (deliver) {
      picked = readEntityIdFromReadback(locked->result, locked->yUp, locked->entityIdTable,
                                        locked->pixelX, locked->pixelY);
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
  rb->readBackTexture(QRhiReadbackDescription(entityIdTexture), &entry->result);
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

  State::ensure(state_, rhi, output->sampleCount(), true, profile_, gpuRecreateCount_);
  auto &s = *state_;
  s.lastRenderCache.valid = false;
  s.lastRenderCache.prepassReady = false;
  if (profile_.dynamicResolutionEnabled && gpuTimestampsSupported && gpuFrameMs > 0.0) {
    (void)dynamicResolution_.observeFrameTimeMs(gpuFrameMs);
  }
  const QSize outputSize = output->pixelSize();
  const QSize internalRenderSize =
      computeScaledRenderSize(outputSize, dynamicResolution_.currentScale());
  s.resize(outputSize, internalRenderSize);
  State::UploadTransaction tx(s, rhi->nextResourceUpdateBatch());
  s.syncAssetCaches(models, images, document, frame, tx, true);
  s.uploadDefaultDfgIfNeeded(tx);

  if (!frame.environment.has_value()) {
    throw Error("render", "Scene3D requires frame environment");
  }
  const auto env = applyRenderProfileToEnvironment(*frame.environment, profile_);
  const auto camera = resolveCamera3D(document, frame);
  const auto eye = vector(camera.position);
  const auto destination = vector(camera.target);
  const auto up = camera.up.has_value() ? vector(*camera.up) : QVector3D(0, 1, 0);
  QMatrix4x4 view, projection;
  view.lookAt(eye, destination, up);
  const float near = static_cast<float>(camera.near.value_or(.05));
  const float far = static_cast<float>(camera.far.value_or(10000.0));
  projection.perspective(static_cast<float>(camera.fov),
                         float(s.size.width()) / std::max(1, s.size.height()), near, far);

  SceneUniform3D scene;
  const QMatrix4x4 viewProjection = rhi->clipSpaceCorrMatrix() * projection * view;
  scene.viewProjection = viewProjection;
  scene.view = view;
  scene.inverseViewProjection = scene.viewProjection.inverted();
  scene.cameraNear = {eye.x(), eye.y(), eye.z(), near};
  scene.targetFar = {destination.x(), destination.y(), destination.z(), far};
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
  resolveWorldTransformsAndOrder(frame, world, orderedEntities);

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
  skyCamera.pixelSize = s.renderSize;
  skyCamera.far = far;
  s.sky.prepareBackground(tx.batch(), s.forwardPass.hdrPassDescriptor(), skyCamera);

  ForwardPbrPass3D::packLights(scene, orderedEntities, world);
  const std::size_t renderedEntityCount =
      s.collectEntityDraws(frame, orderedEntities, world, view, tx);

  // Projected decals share the scene's PBR material and shadow response.
  const auto &decals = s.decals.prepareTyped(frame, models, world, &document);
  for (const auto &decal : decals) {
    if (!images || !images->contains(decal.assetId)) {
      throw Error("asset", "Scene decal image is not prepared: " + decal.assetId);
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
    auto &gpuMesh = s.dynamicMesh(key, vertices, {}, tx);
    ModelMaterial mat;
    mat.metallic = 0;
    mat.roughness = 1;
    mat.color = {1, 1, 1, decal.opacity};
    mat.alphaMode = "BLEND";
    mat.doubleSided = false;
    mat.baseColorSampler.wrapS = 33071;
    mat.baseColorSampler.wrapT = 33071;
    s.appendDraw(gpuMesh, ForwardPbrPass3D::buildMaterialUniform(mat, QMatrix4x4(), true), mat, "",
                 view, tx, false, true);
    auto &draw = s.draws.back();
    draw.base = "image:" + decal.assetId + ":srgb";
    s.texture(draw.base, images->at(decal.assetId).convertToFormat(QImage::Format_RGBA8888), true,
              tx);
  }

  ParticleCamera3D particleCamera;
  particleCamera.viewProjection = scene.viewProjection.matrix();
  particleCamera.view = view;
  const auto inverseView = view.inverted();
  particleCamera.right = inverseView.mapVector({1, 0, 0});
  particleCamera.up = inverseView.mapVector({0, 1, 0});
  particleCamera.position = eye;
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
    std::vector<SceneVertex3D> vertices;
    vertices.reserve(batch.vertices.size());
    for (const auto &v : batch.vertices) {
      vertices.push_back({v.x, v.y, v.z, v.nx, v.ny, v.nz, 0, 0, v.r, v.g, v.b, v.a});
    }
    auto &gpuMesh =
        s.dynamicMesh("dynamic:particle:" + std::to_string(particleMeshSlot++), vertices, {}, tx);
    ModelMaterial source;
    source.color = {1, 1, 1, 1};
    source.roughness = .8F;
    source.metallic = 0;
    source.alphaMode = "BLEND";
    source.doubleSided = false;
    auto m = ForwardPbrPass3D::buildMaterialUniform(source, QMatrix4x4(), false);
    m.flags[3] = batch.unlit ? 1.F : 0.F;
    s.appendDraw(gpuMesh, m, source, "", view, tx, false, false);
    auto &draw = s.draws.back();
    draw.depth = batch.depth;
    draw.additive = batch.additive;
  }
  (void)s.trimDynamicMeshes();
  s.buildInstancedBatches(tx.batch());

  const std::vector<const schema::NativeFrameEntity3D *> *shadowOrderedEntities = &orderedEntities;
  if (!profile_.localPointShadowsEnabled) {
    std::size_t shadowCastingPointLights = 0;
    for (const auto *entry : orderedEntities) {
      if (!entry->light3d.has_value()) {
        continue;
      }
      if (const auto *pt = std::get_if<schema::NativeGameLight3DPoint>(&*entry->light3d);
          pt && pt->castShadow.value_or(false)) {
        ++shadowCastingPointLights;
      }
    }
    if (shadowCastingPointLights > 0) {
      s.filteredShadowEntityStorageScratch.clear();
      s.filteredShadowEntityStorageScratch.reserve(shadowCastingPointLights);
      s.shadowOrderedEntitiesScratch = orderedEntities;
      for (std::size_t i = 0; i < s.shadowOrderedEntitiesScratch.size(); ++i) {
        const auto *entry = s.shadowOrderedEntitiesScratch[i];
        if (!entry->light3d.has_value()) {
          continue;
        }
        if (const auto *pt = std::get_if<schema::NativeGameLight3DPoint>(&*entry->light3d);
            pt && pt->castShadow.value_or(false)) {
          s.filteredShadowEntityStorageScratch.push_back(*entry);
          std::get<schema::NativeGameLight3DPoint>(
              *s.filteredShadowEntityStorageScratch.back().light3d)
              .castShadow = false;
          s.shadowOrderedEntitiesScratch[i] = &s.filteredShadowEntityStorageScratch.back();
        }
      }
      shadowOrderedEntities = &s.shadowOrderedEntitiesScratch;
    }
  }

  ShadowPassPlanInput3D shadowPlanInput;
  shadowPlanInput.rhi = rhi;
  shadowPlanInput.environment = &env;
  shadowPlanInput.orderedEntities = shadowOrderedEntities;
  shadowPlanInput.view = view;
  shadowPlanInput.projection = projection;
  shadowPlanInput.worldTransforms = &world;
  shadowPlanInput.updates = tx.batch();
  if (!env.shadows.enabled && s.shadowPass.shadowLayerCount() > 0) {
    s.shadowPass.initialize(rhi);
    s.forwardPass.invalidatePipelinesAndBindings();
  }
  if (s.shadowPass.plan(shadowPlanInput, scene)) {
    s.forwardPass.invalidatePipelinesAndBindings();
  }

  QByteArray materials(
      static_cast<qsizetype>(s.draws.size()) * static_cast<qsizetype>(s.materialStride), 0);
  for (const auto &draw : s.draws) {
    std::memcpy(materials.data() + static_cast<std::ptrdiff_t>(draw.uniform) *
                                       static_cast<std::ptrdiff_t>(s.materialStride),
                &draw.material, sizeof(MaterialUniform3D));
  }
  if (!materials.isEmpty()) {
    tx.batch()->updateDynamicBuffer(s.materialBuffer.get(), 0, materials.size(),
                                    materials.constData());
  }
  tx.batch()->updateDynamicBuffer(s.sceneBuffer.get(), 0, sizeof(scene), &scene);
  CopyUniform copy;
  copy.correction = rhi->clipSpaceCorrMatrix();
  copy.parameters = {rhi->isYUpInFramebuffer() ? 1.F : 0.F, 0, 0, 0};
  tx.batch()->updateDynamicBuffer(s.copyBuffer.get(), 0, sizeof(copy), &copy);
  tx.batch()->uploadTexture(s.hud.get(), paintHud3DTyped(document, frame, s.size, fonts));

  ShadowPassExecuteInput3D shadowExecInput;
  shadowExecInput.rhi = rhi;
  shadowExecInput.cb = cb;
  shadowExecInput.materialBuffer = s.materialBuffer.get();
  shadowExecInput.materialStride = s.materialStride;
  shadowExecInput.skinPaletteBuffer = s.skinPaletteBuffer.get();
  shadowExecInput.instanceBuffer = s.instanceBuffer.get();
  shadowExecInput.textures = &s.textures;
  shadowExecInput.samplers = &s.samplers;
  shadowExecInput.draws = &s.draws;
  shadowExecInput.instancedBatches = &s.instancedBatches;
  const auto shadowStats = s.shadowPass.execute(shadowExecInput, tx.batchRef());
  tx.commitIfSubmitted();

  const bool effectiveGtaoEnabled = gtaoEnabled_ && profile_.gtaoAllowed;
  PrepassOutput3D prepassOut;
  if (entityPickingEnabled_ || effectiveGtaoEnabled) {
    PrepassInput3D prepassInput;
    prepassInput.rhi = rhi;
    prepassInput.cb = cb;
    prepassInput.size = s.renderSize;
    prepassInput.viewProjection = viewProjection;
    prepassInput.skinPaletteBuffer = s.skinPaletteBuffer.get();
    prepassInput.textures = &s.textures;
    prepassInput.samplers = &s.samplers;
    prepassInput.draws = &s.draws;
    prepassInput.entityIdTable = &s.entityIdTable;
    prepassInput.requestReadback = entityPickingEnabled_;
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
    gtaoInput.fovDegrees = static_cast<float>(camera.fov);
    gtaoInput.nearPlane = near;
    gtaoInput.farPlane = far;
    gtaoOut = s.gtaoPass.execute(gtaoInput, tx.batchRef());
    tx.commitIfSubmitted();
    if (gtaoOut.aoTexture != nullptr) {
      activeGtaoTexture = gtaoOut.aoTexture;
    }
  }
  if (s.lastGtaoTexture != activeGtaoTexture) {
    s.forwardPass.invalidatePipelinesAndBindings();
    s.lastGtaoTexture = activeGtaoTexture;
  }

  const auto background = parseLinearColor(env.background);
  ForwardPbrPassInput3D forwardInput;
  forwardInput.rhi = rhi;
  forwardInput.cb = cb;
  forwardInput.size = s.renderSize;
  forwardInput.backgroundColor = QColor::fromRgbF(background[0], background[1], background[2], 1);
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
  forwardInput.samplers = &s.samplers;
  forwardInput.draws = &s.draws;
  forwardInput.instancedBatches = &s.instancedBatches;
  forwardInput.sky = &s.sky;
  forwardInput.effects = &s.effects;
  const auto forwardOutput = s.forwardPass.execute(forwardInput, tx.batchRef());
  tx.commitIfSubmitted();

  const bool runPostFx = profile_.postProcessingEnabled && profile_.smaaEnabled;
  QRhiTexture *finalTex = forwardOutput.hdrTexture;
  PostFXReport3D postReport{};
  std::size_t postPasses = 0;
  std::size_t postTargetBytes = 0;
  if (runPostFx) {
    const std::uint64_t requiredPostBytes = computePostFXTargetBytes(s.renderSize);
    if (requiredPostBytes > profile_.maxPostFxTargetBytes) {
      throw Error("resource_limit", "Scene PostFX target budget exceeded");
    }
    finalTex = s.post.renderTyped(rhi, cb, forwardOutput.hdrTexture, s.renderSize, env);
    postReport = s.post.reportTyped();
    postPasses =
        postReport.active ? (4 + (postReport.bloom ? 13 : 0) + (postReport.vignette ? 1 : 0)) : 0;
    postTargetBytes = static_cast<std::size_t>(requiredPostBytes);
  } else {
    postReport.toneMapping = "none";
    postReport.antialias = "off";
    postReport.bloom = false;
    postReport.vignette = false;
    postReport.active = false;
  }
  if (overlay_.mask != OverlayNone) {
    ResourceUpdateBatchGuard overlayUpdate(rhi->nextResourceUpdateBatch());
    if (!overlayUpdate) {
      throw Error("render", "GPU resource update batch pool exhausted");
    }
    const bool drawOverlay = s.editorOverlayPass.prepare(
        rhi, output, overlayUpdate.get(), viewProjection, eye, document, frame, overlay_, false);
    s.copyFinalAndHud(cb, output, finalTex, drawOverlay ? &overlayUpdate : nullptr, drawOverlay);
  } else {
    s.copyFinalAndHud(cb, output, finalTex);
  }

  s.lastRenderCache.cb = cb;
  s.lastRenderCache.signature = computeFramePickSignature(document, frame, camera, models.get(),
                                                          images.get(), s.size, s.resourceGeneration);
  s.lastRenderCache.viewProjection = viewProjection;
  s.lastRenderCache.prepassReady = (entityPickingEnabled_ || effectiveGtaoEnabled) &&
                                   prepassOut.entityIdTexture != nullptr &&
                                   s.renderSize == s.size;
  s.lastRenderCache.valid = true;

  const auto renderEnd = std::chrono::steady_clock::now();
  const double renderCpuMs =
      std::chrono::duration<double, std::milli>(renderEnd - renderStart).count();

  const auto skyReport = s.sky.reportTyped();
  const std::size_t sceneDrawCalls = forwardOutput.drawCalls;
  const std::size_t fullscreenDrawCalls = postPasses + gtaoOut.passCount + 3;
  const auto *cube = s.sky.cubeTexture();
  std::size_t skyTexBytes =
      cube ? std::size_t(cube->pixelSize().width()) * cube->pixelSize().height() * 6 * 8 : 0;
  if (s.sky.environmentTexture()) {
    skyTexBytes += 2ULL * 768ULL * 1024ULL * 8ULL;
  }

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
  auto sky = skyReport;
  sky.builds = s.skyBuilds;
  sky.textureBytes = skyTexBytes;
  sky.maxMip = Sky3D::MaxMip;
  sky.ggxSamples = Sky3D::GgxSamples;
  report.sky = std::move(sky);
  report.postfx = postReport;
  report.passes = postPasses;
  report.targetBytes = postTargetBytes;
  report.maxTargetBytes = profile_.maxPostFxTargetBytes;
  report.smaa = runPostFx ? "1x-medium" : "off";
  report.bloomMips = (runPostFx && profile_.bloomEnabled) ? 5 : 0;
  report.shadowMapSize = effectiveShadowMapSize;
  report.shadowTextureBytes = s.shadowPass.textureBytes();
  report.scenePipelineCount = forwardOutput.pipelineCount + s.shadowPass.pipelineCount();
  report.sceneMeshCount = s.meshes.size();
  report.dynamicMeshAllocations = s.dynamicMeshAllocations;
  report.sceneImageTextureCount = s.textures.size();
  report.camera = camera;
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
  report.totalDrawCalls = sceneDrawCalls + shadowStats.drawCalls + fullscreenDrawCalls;
  report.totalTriangles = forwardOutput.triangles + shadowStats.triangles + fullscreenDrawCalls;
  report.geometryCountScope = "scene and shadow geometry; fullscreen adds postFX, sky, "
                              "final copy and HUD";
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
