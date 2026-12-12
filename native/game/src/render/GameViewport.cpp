#include "GameViewport.h"
#include "EditorOverlayPass3D.h"
#include "ResourceUpdateBatchGuard.h"
#include "SelectedModelNodes.h"
#include <QBuffer>
#include <QCursor>
#include <QFile>
#include <QFont>
#include <QImageReader>
#include <QKeyEvent>
#include <QMatrix3x3>
#include <QMatrix4x4>
#include <QMetaObject>
#include <QMouseEvent>
#include <QPainter>
#include <QQuaternion>
#include <QQuickWindow>
#include <QVector>
#include <QVector3D>
#include <QVector4D>
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <numbers>
#include <rhi/qrhi.h>
#include <rhi/qshader.h>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

static void initializeGameShaders() {
  static const bool initialized = [] {
    Q_INIT_RESOURCE(game_shaders);
    Q_INIT_RESOURCE(game_pbr_shaders);
    return true;
  }();
  (void)initialized;
}

namespace nodetool::game {
namespace {

struct Vertex {
  float x, y, z, r, g, b, a, u = 0.0F, v = 0.0F;
};

struct Draw {
  int offset = 0;
  int count = 0;
  std::string texture;
  const PreparedModel *model = nullptr;
  std::size_t imageIndex = 0;
};

struct Geometry {
  std::vector<Vertex> vertices;
  std::vector<Draw> draws;

  void clearRetainingCapacity() noexcept {
    vertices.clear();
    draws.clear();
  }
};

constexpr int MaxVertices = 1'000'000;
constexpr std::size_t kInitialFallbackVertices = 4096;

QVector3D vector3(const std::array<double, 3> &value) noexcept {
  return {static_cast<float>(value[0]), static_cast<float>(value[1]), static_cast<float>(value[2])};
}

QShader loadShader(const QString &path) {
  QFile file(path);
  if (!file.open(QIODevice::ReadOnly)) {
    throw Error("render", "Shader asset is unavailable: " + path.toStdString());
  }
  auto result = QShader::fromSerialized(file.readAll());
  if (!result.isValid()) {
    throw Error("render", "Shader asset is invalid: " + path.toStdString());
  }
  return result;
}

QMatrix4x4 transformMatrix(const schema::NativeGameTransform &value) {
  QMatrix4x4 m;
  m.translate(vector3(value.position));
  m.rotate(QQuaternion(static_cast<float>(value.rotation[3]), static_cast<float>(value.rotation[0]),
                       static_cast<float>(value.rotation[1]),
                       static_cast<float>(value.rotation[2])));
  m.scale(vector3(value.scale));
  return m;
}

QVector3D applyNormalMatrix(const QMatrix3x3 &normalMat, QVector3D normal) noexcept {
  return {normalMat(0, 0) * normal.x() + normalMat(0, 1) * normal.y() +
              normalMat(0, 2) * normal.z(),
          normalMat(1, 0) * normal.x() + normalMat(1, 1) * normal.y() +
              normalMat(1, 2) * normal.z(),
          normalMat(2, 0) * normal.x() + normalMat(2, 1) * normal.y() +
              normalMat(2, 2) * normal.z()};
}

float upper3x3Determinant(const QMatrix4x4 &m) noexcept {
  return m(0, 0) * (m(1, 1) * m(2, 2) - m(1, 2) * m(2, 1)) -
         m(0, 1) * (m(1, 0) * m(2, 2) - m(1, 2) * m(2, 0)) +
         m(0, 2) * (m(1, 0) * m(2, 1) - m(1, 1) * m(2, 0));
}

struct PrimitiveTri {
  QVector3D a;
  QVector3D b;
  QVector3D c;
  QVector3D normal;
};

const std::vector<PrimitiveTri> &boxPrimitiveTemplate() {
  static const std::vector<PrimitiveTri> kTris = [] {
    const std::array<QVector3D, 8> p = {
        QVector3D(-0.5F, -0.5F, -0.5F), {0.5F, -0.5F, -0.5F}, {0.5F, 0.5F, -0.5F},
        {-0.5F, 0.5F, -0.5F},           {-0.5F, -0.5F, 0.5F}, {0.5F, -0.5F, 0.5F},
        {0.5F, 0.5F, 0.5F},             {-0.5F, 0.5F, 0.5F}};
    constexpr int index[] = {0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
                             3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5};
    std::vector<PrimitiveTri> tris;
    tris.reserve(12);
    for (int i = 0; i < 36; i += 3) {
      const QVector3D a = p[index[i]];
      const QVector3D b = p[index[i + 1]];
      const QVector3D c = p[index[i + 2]];
      tris.push_back({a, b, c, QVector3D::normal(b - a, c - a)});
    }
    return tris;
  }();
  return kTris;
}

std::vector<PrimitiveTri> buildSphereOrCapsuleTemplate(bool capsule) {
  constexpr int rings = 16;
  constexpr int segments = 24;
  std::array<std::array<QVector3D, segments + 1>, rings + 1> grid{};
  for (int ring = 0; ring <= rings; ++ring) {
    const float latitude =
        -std::numbers::pi_v<float> / 2.0F + std::numbers::pi_v<float> * ring / rings;
    const float cosLat = 0.5F * std::cos(latitude);
    float y = 0.5F * std::sin(latitude);
    if (capsule) {
      y += y >= 0.0F ? 0.25F : -0.25F;
    }
    for (int seg = 0; seg <= segments; ++seg) {
      const float longitude = 2.0F * std::numbers::pi_v<float> * seg / segments;
      grid[static_cast<std::size_t>(ring)][static_cast<std::size_t>(seg)] = {
          cosLat * std::cos(longitude), y, cosLat * std::sin(longitude)};
    }
  }
  std::vector<PrimitiveTri> tris;
  tris.reserve(static_cast<std::size_t>(rings * segments * 2));
  for (int y = 0; y < rings; ++y) {
    const auto ry = static_cast<std::size_t>(y);
    const auto ry1 = static_cast<std::size_t>(y + 1);
    for (int x = 0; x < segments; ++x) {
      const auto sx = static_cast<std::size_t>(x);
      const auto sx1 = static_cast<std::size_t>(x + 1);
      const QVector3D p00 = grid[ry][sx];
      const QVector3D p10 = grid[ry1][sx];
      const QVector3D p11 = grid[ry1][sx1];
      const QVector3D p01 = grid[ry][sx1];
      tris.push_back({p00, p10, p11, QVector3D::normal(p10 - p00, p11 - p00)});
      tris.push_back({p00, p11, p01, QVector3D::normal(p11 - p00, p01 - p00)});
    }
  }
  return tris;
}

const std::vector<PrimitiveTri> &spherePrimitiveTemplate() {
  static const std::vector<PrimitiveTri> kTris = buildSphereOrCapsuleTemplate(false);
  return kTris;
}

const std::vector<PrimitiveTri> &capsulePrimitiveTemplate() {
  static const std::vector<PrimitiveTri> kTris = buildSphereOrCapsuleTemplate(true);
  return kTris;
}

const QVector3D &fallbackLightDir() noexcept {
  static const QVector3D kDir = QVector3D(0.4F, 0.8F, 0.5F).normalized();
  return kDir;
}

void appendDrawMerged(std::vector<Draw> &draws, int first, int count, std::string texture,
                      const PreparedModel *model, std::size_t imageIndex) {
  if (count <= 0) {
    return;
  }
  if (!draws.empty()) {
    auto &prev = draws.back();
    if (prev.offset + prev.count == first && prev.texture == texture) {
      prev.count += count;
      return;
    }
  }
  draws.push_back({first, count, std::move(texture), model, imageIndex});
}

struct PoseCacheKey {
  const PreparedModel *model = nullptr;
  std::size_t animationIndex = 0;

  bool operator==(const PoseCacheKey &) const = default;
};

struct PoseCacheKeyHash {
  std::size_t operator()(const PoseCacheKey &k) const noexcept {
    const std::size_t h1 = std::hash<const void *>{}(k.model);
    const std::size_t h2 = std::hash<std::size_t>{}(k.animationIndex);
    return h1 ^ (h2 + 0x9e3779b97f4a7c15ULL + (h1 << 6U) + (h1 >> 2U));
  }
};

struct PrecomputedJoint {
  QMatrix4x4 matrix;
  QMatrix3x3 normalMatrix;
};

void buildFallbackGeometry(
    const schema::NativeFrame3D &frame, const std::shared_ptr<const RenderModels> &models,
    std::unordered_map<const PreparedModel *, std::vector<bool>> &selectedNodesCache,
    Geometry &result) {
  result.clearRetainingCapacity();
  auto &out = result.vertices;
  const QVector3D lightDir = fallbackLightDir();
  const double animTime = static_cast<double>(frame.tick) / 60.0;
  std::unordered_map<PoseCacheKey, ModelPose, PoseCacheKeyHash> framePoseCache;
  std::vector<PrecomputedJoint> jointScratch;

  for (const auto &entity : frame.entities) {
    if (!entity.visual.has_value()) {
      continue;
    }
    const QMatrix4x4 entityTransform = transformMatrix(entity.transform);
    if (const auto *vis = std::get_if<schema::NativeFrameEntity3DVisualModel>(&*entity.visual)) {
      if (!models) {
        throw Error("asset", "Prepared model cache unavailable");
      }
      const auto &id = vis->assetId;
      const auto found = models->find(id);
      if (found == models->end()) {
        throw Error("asset", "Model not prepared: " + id);
      }
      const PreparedModel *assetPtr = found->second.get();
      const auto &asset = *assetPtr;
      const auto animationIndex =
          static_cast<std::size_t>(std::max<std::int64_t>(0, vis->animation.value_or(0)));
      const PoseCacheKey poseKey{assetPtr, animationIndex};
      auto poseIt = framePoseCache.find(poseKey);
      if (poseIt == framePoseCache.end()) {
        poseIt = framePoseCache
                     .emplace(poseKey, sampleModel(asset, animationIndex, animTime, true))
                     .first;
      }
      const auto &pose = poseIt->second;

      auto selIt = selectedNodesCache.find(assetPtr);
      if (selIt == selectedNodesCache.end()) {
        selIt = selectedNodesCache.emplace(assetPtr, selectedModelNodes(asset)).first;
      }
      const auto &selectedNodes = selIt->second;
      const QMatrix3x3 entityNormalMat = entityTransform.normalMatrix();

      for (std::size_t nodeIndex = 0; nodeIndex < asset.nodes.size(); ++nodeIndex) {
        const auto &node = asset.nodes[nodeIndex];
        if (!selectedNodes[nodeIndex] || node.mesh < 0) {
          continue;
        }
        const auto &matrix = pose.world.at(nodeIndex);
        QMatrix4x4 nodeMatrix(matrix.data());
        nodeMatrix = nodeMatrix.transposed();
        const QMatrix4x4 model = entityTransform * nodeMatrix;
        const QMatrix3x3 modelNormalMat = model.normalMatrix();

        if (node.skin >= 0) {
          const auto &skinJoints = pose.joints.at(static_cast<std::size_t>(node.skin));
          jointScratch.resize(skinJoints.size());
          for (std::size_t j = 0; j < skinJoints.size(); ++j) {
            QMatrix4x4 jm(skinJoints[j].data());
            jm = jm.transposed();
            jointScratch[j] = {jm, jm.normalMatrix()};
          }
        }

        for (const auto &primitive : asset.meshes.at(static_cast<std::size_t>(node.mesh))) {
          const int first = static_cast<int>(out.size());
          if (out.size() + primitive.indices.size() > static_cast<std::size_t>(MaxVertices)) {
            throw Error("resource_limit", "Render vertex budget exceeded");
          }
          ModelMaterial material;
          if (primitive.material >= 0) {
            material = asset.materials.at(static_cast<std::size_t>(primitive.material));
          }
          for (const auto index : primitive.indices) {
            const auto &vertex = primitive.vertices.at(index);
            QVector3D p(vertex.position[0], vertex.position[1], vertex.position[2]);
            QVector3D normal(vertex.normal[0], vertex.normal[1], vertex.normal[2]);
            if (node.skin >= 0) {
              QVector3D skinned;
              QVector3D skinnedNormal;
              for (int joint = 0; joint < 4; ++joint) {
                const float w = vertex.weights[joint];
                if (w <= 0.0F) {
                  continue;
                }
                const auto &pj = jointScratch.at(vertex.joints[joint]);
                skinned += pj.matrix.map(p) * w;
                skinnedNormal += applyNormalMatrix(pj.normalMatrix, normal) * w;
              }
              p = entityTransform.map(skinned);
              normal = applyNormalMatrix(entityNormalMat, skinnedNormal).normalized();
            } else {
              p = model.map(p);
              normal = applyNormalMatrix(modelNormalMat, normal).normalized();
            }
            const float light = 0.35F + 0.65F * std::max(0.0F, QVector3D::dotProduct(normal, lightDir));
            out.push_back({p.x(), p.y(), p.z(), material.color[0] * vertex.color[0] * light,
                           material.color[1] * vertex.color[1] * light,
                           material.color[2] * vertex.color[2] * light,
                           material.color[3] * vertex.color[3], vertex.uv[0], vertex.uv[1]});
          }
          if (material.image >= 0) {
            const auto imgIdx = static_cast<std::size_t>(material.image);
            appendDrawMerged(result.draws, first, static_cast<int>(out.size()) - first,
                             id + ":" + std::to_string(material.image), assetPtr, imgIdx);
          } else {
            appendDrawMerged(result.draws, first, static_cast<int>(out.size()) - first, {}, nullptr,
                             0);
          }
        }
      }
      continue;
    }

    const auto *prim = std::get_if<schema::NativeGameVisualPrimitive>(&*entity.visual);
    if (!prim) {
      continue;
    }
    const int first = static_cast<int>(out.size());
    const std::array<float, 4> color =
        prim->omittedFields_.test(2)
            ? std::array<float, 4>{0.6F, 0.7F, 0.9F, 1.0F}
            : std::array<float, 4>{static_cast<float>(prim->color[0]),
                                   static_cast<float>(prim->color[1]),
                                   static_cast<float>(prim->color[2]),
                                   static_cast<float>(prim->color[3])};
    QMatrix4x4 model = entityTransform;
    model.scale(vector3(prim->size));
    const QMatrix3x3 normalMat = model.normalMatrix();
    const float detSign = upper3x3Determinant(model) < 0.0F ? -1.0F : 1.0F;
    const std::vector<PrimitiveTri> &tris =
        (prim->shape == schema::NativeGameVisualPrimitiveShape::Box)
            ? boxPrimitiveTemplate()
            : ((prim->shape == schema::NativeGameVisualPrimitiveShape::Capsule)
                   ? capsulePrimitiveTemplate()
                   : spherePrimitiveTemplate());
    if (out.size() + tris.size() * 3U > static_cast<std::size_t>(MaxVertices)) {
      throw Error("resource_limit", "Render vertex budget exceeded");
    }
    for (const auto &tri : tris) {
      const QVector3D worldNormal = (applyNormalMatrix(normalMat, tri.normal) * detSign).normalized();
      const float light =
          0.35F + 0.65F * std::max(0.0F, QVector3D::dotProduct(worldNormal, lightDir));
      const float cr = color[0] * light;
      const float cg = color[1] * light;
      const float cb = color[2] * light;
      const float ca = color[3];
      const QVector3D pa = model.map(tri.a);
      const QVector3D pb = model.map(tri.b);
      const QVector3D pc = model.map(tri.c);
      out.push_back({pa.x(), pa.y(), pa.z(), cr, cg, cb, ca, 0.0F, 0.0F});
      out.push_back({pb.x(), pb.y(), pb.z(), cr, cg, cb, ca, 0.0F, 0.0F});
      out.push_back({pc.x(), pc.y(), pc.z(), cr, cg, cb, ca, 0.0F, 0.0F});
    }
    appendDrawMerged(result.draws, first, static_cast<int>(out.size()) - first, {}, nullptr, 0);
  }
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

const schema::NativeGameEnvironment3D *
findActiveSceneEnvironment(const schema::NativeGame3dDocument &doc3d,
                           const schema::NativeFrame3D &f3d, std::string_view &resolvedSceneId) {
  resolvedSceneId = (!f3d.omittedFields_.test(2) && !f3d.sceneId.empty())
                        ? std::string_view{f3d.sceneId}
                        : std::string_view{doc3d.initialSceneId};
  for (const auto &scene : doc3d.scenes) {
    if (scene.id == resolvedSceneId && scene.environment.has_value()) {
      return &*scene.environment;
    }
  }
  return nullptr;
}

const std::vector<schema::NativeGameHudWidget> *
hudWidgets(const schema::NativeGameDocument &document) {
  if (const auto *d3 = std::get_if<schema::NativeGame3dDocument>(&document)) {
    return &d3->hud;
  }
  if (const auto *d2 = std::get_if<schema::NativeGame2dDocument>(&document)) {
    return &d2->hud;
  }
  return nullptr;
}

struct HudFrameValues {
  std::uint64_t tick = 0;
  double score = 0.0;
  double health = 0.0;
};

HudFrameValues hudFrameValues(const schema::NativeFrame &frame) {
  if (const auto *f3 = std::get_if<schema::NativeFrame3D>(&frame)) {
    return {static_cast<std::uint64_t>(std::max<std::int64_t>(0, f3->tick)), f3->score, f3->health};
  }
  if (const auto *f2 = std::get_if<schema::NativeFrame2D>(&frame)) {
    return {static_cast<std::uint64_t>(std::max<std::int64_t>(0, f2->tick)), f2->score, f2->health};
  }
  return {};
}

QString formatHudText(const std::string &raw, const HudFrameValues &values) {
  QString text = QString::fromStdString(raw);
  if (raw.find('{') == std::string::npos) {
    return text;
  }
  if (raw.find("{tick}") != std::string::npos) {
    text.replace(QStringLiteral("{tick}"), QString::number(values.tick));
  }
  if (raw.find("{score}") != std::string::npos) {
    text.replace(QStringLiteral("{score}"), QString::number(values.score));
  }
  if (raw.find("{health}") != std::string::npos) {
    text.replace(QStringLiteral("{health}"), QString::number(values.health));
  }
  return text;
}

struct ResolvedHudWidget {
  bool isButton = false;
  std::array<double, 4> bounds{};
  QString text;

  bool operator==(const ResolvedHudWidget &) const = default;
};

struct ResolvedHudKey {
  QSize size;
  std::vector<ResolvedHudWidget> widgets;

  bool operator==(const ResolvedHudKey &) const = default;
};

QRectF boundsRect(const std::array<double, 4> &b, QSizeF size) {
  return {b[0] * size.width(), b[1] * size.height(), b[2] * size.width(), b[3] * size.height()};
}

void resolveHudWidgets(const std::vector<schema::NativeGameHudWidget> &widgets,
                       const HudFrameValues &values, std::vector<ResolvedHudWidget> &out) {
  out.clear();
  out.reserve(widgets.size());
  for (const auto &widget : widgets) {
    if (const auto *button = std::get_if<schema::NativeGameHudWidgetButton>(&widget)) {
      out.push_back({true, button->bounds, formatHudText(button->text, values)});
    } else if (const auto *text = std::get_if<schema::NativeGameHudWidgetText>(&widget)) {
      out.push_back({false, text->bounds, formatHudText(text->text, values)});
    }
  }
}

QImage paintResolvedHud(const std::vector<ResolvedHudWidget> &widgets, QSize size) {
  QImage image(size, QImage::Format_RGBA8888_Premultiplied);
  image.fill(Qt::transparent);
  if (widgets.empty()) {
    return image;
  }
  QPainter painter(&image);
  painter.setRenderHint(QPainter::Antialiasing);
  painter.setFont(QFont(QStringLiteral("Sans Serif"), 14));
  for (const auto &widget : widgets) {
    const auto rect = boundsRect(widget.bounds, size);
    if (widget.isButton) {
      painter.setPen(QColor(155, 163, 178));
      painter.setBrush(QColor(40, 46, 58, 240));
      painter.drawRoundedRect(rect, 4, 4);
    }
    painter.setPen(QColor(244, 246, 250));
    painter.drawText(rect.adjusted(8, 0, -8, 0), Qt::AlignVCenter | Qt::AlignLeft, widget.text);
  }
  return image;
}

const std::shared_ptr<const schema::NativeGameDocument> &emptyDocumentSnapshot() {
  static const auto kEmpty = std::make_shared<const schema::NativeGameDocument>();
  return kEmpty;
}

// Thread affinity: Qt RHI render thread only.
// Lazily allocated fixed 3D fallback renderer used ONLY for 3D documents without
// an authored scene.environment. Zero GPU resources are allocated for 2D or PBR
// 3D documents (R3-11 / R4-13).
class Fallback3D {
public:
  struct Stats {
    std::uint64_t gpuRecreateCount = 0;
    std::uint64_t pipelineBuilds = 0;
    std::uint64_t hudUploads = 0;
    std::uint64_t staticUploads = 0;
  };

  Fallback3D() = default;
  Fallback3D(const Fallback3D &) = delete;
  Fallback3D &operator=(const Fallback3D &) = delete;

  [[nodiscard]] bool hasGpuResources() const noexcept { return deviceReady_; }
  [[nodiscard]] std::uint64_t gpuRecreateCount() const noexcept { return stats_.gpuRecreateCount; }
  [[nodiscard]] std::uint64_t pipelineBuilds() const noexcept { return stats_.pipelineBuilds; }
  [[nodiscard]] std::uint64_t hudUploads() const noexcept { return stats_.hudUploads; }
  [[nodiscard]] std::uint64_t staticUploads() const noexcept { return stats_.staticUploads; }
  [[nodiscard]] std::size_t residentTextureCount() const noexcept { return surfaces_.size(); }

  void releaseResources() noexcept {
    editorOverlayPass3d_.releaseResources();
    hudPipeline_.reset();
    hudPassDesc_.reset();
    hudBindings_.reset();
    hud_.reset();
    hudSize_ = {};
    hudPipelineFormat_.clear();
    hudPipelineSamples_ = 0;
    hasCommittedHud_ = false;
    committedHudKey_ = {};

    meshPipeline_.reset();
    meshPassDesc_.reset();
    meshPipelineFormat_.clear();
    meshPipelineSamples_ = 0;

    surfaces_.clear();
    decodedPixels_ = 0;
    boundModels_.reset();
    selectedNodesCache_.clear();

    shadowPipeline_.reset();
    shadowBindings_.reset();
    shadowTarget_.reset();
    shadowPass_.reset();
    shadowTexture_.reset();
    shadowSampler_.reset();
    meshBindings_.reset();
    hudLayoutBindings_.reset();
    whiteTexture_.reset();
    sampler_.reset();
    mesh_.reset();
    meshVertexCapacity_ = 0;
    camera_.reset();
    quad_.reset();
    staticResourcesUploaded_ = false;
    shadersLoaded_ = false;
    rhi_ = nullptr;
    deviceReady_ = false;
  }

  RenderReport render(QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *target,
                      const schema::NativeGameDocument &document,
                      const schema::NativeGame3dDocument &doc3d, const schema::NativeFrame3D &f3d,
                      const std::shared_ptr<const schema::NativeFrame> &framePtr,
                      const std::shared_ptr<const RenderModels> &models,
                      const EditorOverlayState &editorOverlay, const std::string &backendName,
                      const std::string &deviceName) {
    ensureDeviceResources(rhi);
    ensureMeshPipeline(rhi, target);

    // Sync prepared model identity before generating geometry so selectedNodesCache_
    // and fallback texture surfaces invalidate on model replacement (R3-14).
    const bool modelsReplaced = (models != boundModels_);
    if (modelsReplaced) {
      surfaces_.clear();
      decodedPixels_ = 0;
      selectedNodesCache_.clear();
      boundModels_ = models;
    }

    buildFallbackGeometry(f3d, models, selectedNodesCache_, geometryScratch_);
    const auto &data = geometryScratch_.vertices;
    const auto &draws = geometryScratch_.draws;

    const QSize size = target->pixelSize();
    const auto *widgets = hudWidgets(document);
    const bool hasHud = widgets != nullptr && !widgets->empty();
    if (hasHud) {
      ensureHudPipeline(rhi, target);
    }

    // Track transactional staging so any exception before cb->beginPass() releases
    // the unsubmitted batch FIRST and rolls back staged surfaces/resources (R3-15 / R4-17).
    std::vector<std::pair<std::string, std::size_t>> stagedSurfaces;
    std::unique_ptr<QRhiBuffer> pendingMesh;
    std::size_t pendingMeshCapacity = meshVertexCapacity_;
    std::unique_ptr<QRhiTexture> pendingHud;
    std::unique_ptr<QRhiShaderResourceBindings> pendingHudBindings;
    bool stagedStaticUploads = false;
    bool stagedHudUpload = false;
    ResolvedHudKey candidateHudKey;

    auto tx = makeResourceUpdateTransaction(rhi, [&]() noexcept {
      for (const auto &[key, pixels] : stagedSurfaces) {
        surfaces_.erase(key);
        decodedPixels_ = (decodedPixels_ >= pixels) ? (decodedPixels_ - pixels) : 0;
      }
      if (modelsReplaced) {
        surfaces_.clear();
        decodedPixels_ = 0;
        boundModels_.reset();
      }
      pendingHudBindings.reset();
      pendingHud.reset();
      pendingMesh.reset();
    });

    // 1. Upload immutable white texture and fullscreen HUD quad ONCE per device init (R3-16 / R4-21).
    if (!staticResourcesUploaded_) {
      QImage white(1, 1, QImage::Format_RGBA8888);
      white.fill(Qt::white);
      tx->uploadTexture(whiteTexture_.get(), white);
      const bool flip = rhi->isYUpInNDC();
      const float top = flip ? 1.0F : -1.0F;
      const float bottom = -top;
      const float quad[] = {-1.0F, top,    0.0F, 0.0F, 1.0F, top,    1.0F, 0.0F,
                            -1.0F, bottom, 0.0F, 1.0F, 1.0F, bottom, 1.0F, 1.0F};
      tx->uploadStaticBuffer(quad_.get(), quad);
      stagedStaticUploads = true;
    }

    // 2. Demand-driven fallback model texture loading for referenced draws only (R3-14).
    for (const auto &batch : draws) {
      if (batch.texture.empty() || surfaces_.contains(batch.texture)) {
        continue;
      }
      if (!batch.model || batch.imageIndex >= batch.model->images.size()) {
        throw Error("asset", "Referenced model image unavailable: " + batch.texture);
      }
      const auto &bytes = batch.model->images[batch.imageIndex].bytes;
      QByteArray encoded = QByteArray::fromRawData(reinterpret_cast<const char *>(bytes.data()),
                                                   static_cast<qsizetype>(bytes.size()));
      QBuffer buffer(&encoded);
      buffer.open(QIODevice::ReadOnly);
      QImageReader reader(&buffer);
      const auto dimensions = reader.size();
      if (!dimensions.isValid() ||
          qint64(dimensions.width()) * dimensions.height() > 16'777'216) {
        throw Error("asset", "Decoded image exceeds pixel budget");
      }
      const auto pixels =
          static_cast<std::size_t>(dimensions.width()) * static_cast<std::size_t>(dimensions.height());
      if (surfaces_.size() >= 256U || decodedPixels_ + pixels > 64U * 1024U * 1024U) {
        throw Error("resource_limit", "Model texture cache exceeds GPU budget");
      }
      const auto image = reader.read().convertToFormat(QImage::Format_RGBA8888);
      if (image.isNull() || qint64(image.width()) * image.height() > 16'777'216) {
        throw Error("asset", "Invalid or over-budget decoded image");
      }
      Surface surface;
      surface.texture.reset(rhi->newTexture(QRhiTexture::RGBA8, image.size()));
      if (!surface.texture->create()) {
        throw Error("render", "Model texture creation failed");
      }
      surface.bindings.reset(rhi->newShaderResourceBindings());
      surface.bindings->setBindings(
          {QRhiShaderResourceBinding::uniformBuffer(
               0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage,
               camera_.get()),
           QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage,
                                                     surface.texture.get(), sampler_.get()),
           QRhiShaderResourceBinding::sampledTexture(2, QRhiShaderResourceBinding::FragmentStage,
                                                     shadowTexture_.get(), shadowSampler_.get())});
      if (!surface.bindings->create()) {
        throw Error("render", "Model texture binding failed");
      }
      tx->uploadTexture(surface.texture.get(), image);
      surfaces_.emplace(batch.texture, std::move(surface));
      decodedPixels_ += pixels;
      stagedSurfaces.emplace_back(batch.texture, pixels);
    }

    // 3. Camera/light uniform upload and geometric dynamic vertex buffer growth (R3-11).
    QMatrix4x4 view;
    QMatrix4x4 projection;
    const auto camera = resolveCamera3D(doc3d, f3d);
    const auto up = camera.up.has_value() ? vector3(*camera.up) : QVector3D(0.0F, 1.0F, 0.0F);
    view.lookAt(vector3(camera.position), vector3(camera.target), up);
    projection.perspective(static_cast<float>(camera.fov),
                           float(size.width()) / std::max(1, size.height()),
                           static_cast<float>(camera.near.value_or(0.05)),
                           static_cast<float>(camera.far.value_or(10000.0)));
    const auto vp = rhi->clipSpaceCorrMatrix() * projection * view;
    QMatrix4x4 lightView;
    QMatrix4x4 lightProjection;
    lightView.lookAt({20.0F, 40.0F, 25.0F}, {0.0F, 0.0F, 0.0F}, {0.0F, 1.0F, 0.0F});
    lightProjection.ortho(-40.0F, 40.0F, -40.0F, 40.0F, 0.1F, 150.0F);
    const auto light = rhi->clipSpaceCorrMatrix() * lightProjection * lightView;
    std::array<float, 36> uniforms{};
    std::copy_n(vp.constData(), 16, uniforms.data());
    std::copy_n(light.constData(), 16, uniforms.data() + 16);
    uniforms[32] = rhi->isClipDepthZeroToOne() ? 1.0F : 0.0F;
    tx->updateDynamicBuffer(camera_.get(), 0, 144, uniforms.data());

    QRhiBuffer *activeMeshBuf = mesh_.get();
    if (!data.empty()) {
      if (!activeMeshBuf || data.size() > meshVertexCapacity_) {
        std::size_t nextCap = std::max<std::size_t>(kInitialFallbackVertices, meshVertexCapacity_);
        while (nextCap < data.size()) {
          nextCap = std::min<std::size_t>(static_cast<std::size_t>(MaxVertices), nextCap * 2U);
        }
        pendingMesh.reset(rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::VertexBuffer,
                                         static_cast<quint32>(nextCap * sizeof(Vertex))));
        if (!pendingMesh->create()) {
          throw Error("render", "GPU fallback vertex buffer allocation failed");
        }
        pendingMeshCapacity = nextCap;
        activeMeshBuf = pendingMesh.get();
      }
      tx->updateDynamicBuffer(activeMeshBuf, 0, static_cast<quint32>(data.size() * sizeof(Vertex)),
                              data.data());
    }

    // 4. Skip empty HUD and cache unchanged rasterized HUD content (R3-16 / R3-12).
    QRhiShaderResourceBindings *activeHudBindings = hudBindings_.get();
    if (hasHud) {
      const bool needResizeHud = (!hud_ || !hudBindings_ || hudSize_ != size);
      QRhiTexture *activeHudTex = hud_.get();
      if (needResizeHud) {
        pendingHud.reset(rhi->newTexture(QRhiTexture::RGBA8, size));
        if (!pendingHud->create()) {
          throw Error("render", "HUD texture creation failed");
        }
        pendingHudBindings.reset(rhi->newShaderResourceBindings());
        pendingHudBindings->setBindings({QRhiShaderResourceBinding::sampledTexture(
            1, QRhiShaderResourceBinding::FragmentStage, pendingHud.get(), sampler_.get())});
        if (!pendingHudBindings->create()) {
          throw Error("render", "HUD binding creation failed");
        }
        activeHudTex = pendingHud.get();
        activeHudBindings = pendingHudBindings.get();
      }

      static const schema::NativeFrame emptyHudFrame{schema::NativeFrame3D{}};
      const HudFrameValues values = hudFrameValues(framePtr ? *framePtr : emptyHudFrame);
      candidateHudKey.size = size;
      resolveHudWidgets(*widgets, values, candidateHudKey.widgets);
      if (needResizeHud || !hasCommittedHud_ || committedHudKey_ != candidateHudKey) {
        tx->uploadTexture(activeHudTex, paintResolvedHud(candidateHudKey.widgets, size));
        stagedHudUpload = true;
      }
    }

    // 5. Commit upload transaction into shadow pass (point of no rollback).
    cb->beginPass(shadowTarget_.get(), Qt::transparent, {1.0F, 0}, tx.takeBatch());
    if (stagedStaticUploads) {
      staticResourcesUploaded_ = true;
      ++stats_.staticUploads;
    }
    if (pendingMesh) {
      mesh_ = std::move(pendingMesh);
      meshVertexCapacity_ = pendingMeshCapacity;
    }
    if (pendingHud) {
      hud_ = std::move(pendingHud);
      hudBindings_ = std::move(pendingHudBindings);
      hudSize_ = size;
    }
    if (stagedHudUpload) {
      committedHudKey_ = std::move(candidateHudKey);
      hasCommittedHud_ = true;
      ++stats_.hudUploads;
    }

    cb->setViewport({0.0F, 0.0F, 1024.0F, 1024.0F});
    if (!data.empty()) {
      cb->setGraphicsPipeline(shadowPipeline_.get());
      cb->setViewport({0.0F, 0.0F, 1024.0F, 1024.0F});
      cb->setShaderResources(shadowBindings_.get());
      const QRhiCommandBuffer::VertexInput input(mesh_.get(), 0);
      cb->setVertexInput(0, 1, &input);
      cb->draw(static_cast<quint32>(data.size()));
    }
    cb->endPass();

    // 6. Single unified scene pass with optional editor overlay and optional HUD (R3-20 / R4-21).
    bool drawOverlay = false;
    ResourceUpdateBatchGuard overlayUpdate;
    if (editorOverlay.mask != OverlayNone) {
      overlayUpdate = ResourceUpdateBatchGuard::acquire(
          rhi, "GPU resource update batch pool exhausted during overlay preparation");
      drawOverlay = editorOverlayPass3d_.prepare(
          rhi, target, overlayUpdate.get(), vp, vector3(camera.position), doc3d, f3d, editorOverlay,
          true);
    }
    cb->beginPass(target, QColor(18, 22, 30), {1.0F, 0},
                  drawOverlay ? overlayUpdate.take() : nullptr);
    cb->setViewport({0.0F, 0.0F, float(size.width()), float(size.height())});
    if (!data.empty()) {
      cb->setGraphicsPipeline(meshPipeline_.get());
      cb->setViewport({0.0F, 0.0F, float(size.width()), float(size.height())});
      const QRhiCommandBuffer::VertexInput input(mesh_.get(), 0);
      cb->setVertexInput(0, 1, &input);
      QRhiShaderResourceBindings *lastSrb = nullptr;
      for (const auto &batch : draws) {
        QRhiShaderResourceBindings *srb =
            batch.texture.empty() ? meshBindings_.get() : surfaces_.at(batch.texture).bindings.get();
        if (srb != lastSrb) {
          cb->setShaderResources(srb);
          lastSrb = srb;
        }
        cb->draw(static_cast<quint32>(batch.count), 1, static_cast<quint32>(batch.offset));
      }
    }
    if (drawOverlay) {
      editorOverlayPass3d_.recordDraw(cb, size);
    }
    if (hasHud) {
      cb->setGraphicsPipeline(hudPipeline_.get());
      cb->setViewport({0.0F, 0.0F, float(size.width()), float(size.height())});
      cb->setShaderResources(activeHudBindings);
      const QRhiCommandBuffer::VertexInput input(quad_.get(), 0);
      cb->setVertexInput(0, 1, &input);
      cb->draw(4);
    }
    cb->endPass();

    RenderReport next;
    next.backend = backendName;
    next.dimension = "3d";
    next.tick = static_cast<std::uint64_t>(std::max<std::int64_t>(0, f3d.tick));
    next.drawCalls = draws.size() + (hasHud ? 1U : 0U);
    next.entitiesRendered = f3d.entities.size();
    next.device = deviceName;
    next.vertices = data.size();
    next.width = size.width();
    next.height = size.height();
    next.shadowMapSize = 1024;
    next.camera = camera;
    return next;
  }

private:
  struct Surface {
    std::unique_ptr<QRhiTexture> texture;
    std::unique_ptr<QRhiShaderResourceBindings> bindings;
  };

  void ensureShadersLoaded() {
    if (shadersLoaded_) {
      return;
    }
    meshVert_ = loadShader(QStringLiteral(":/game/shaders/mesh.vert.qsb"));
    meshFrag_ = loadShader(QStringLiteral(":/game/shaders/mesh.frag.qsb"));
    shadowVert_ = loadShader(QStringLiteral(":/game/shaders/shadow.vert.qsb"));
    shadowFrag_ = loadShader(QStringLiteral(":/game/shaders/shadow.frag.qsb"));
    hudVert_ = loadShader(QStringLiteral(":/game/shaders/hud.vert.qsb"));
    hudFrag_ = loadShader(QStringLiteral(":/game/shaders/hud.frag.qsb"));
    shadersLoaded_ = true;
  }

  void ensureDeviceResources(QRhi *rhi) {
    if (deviceReady_ && rhi_ == rhi) {
      return;
    }
    releaseResources();
    ensureShadersLoaded();

    // Construct candidate device resources locally; commit only after all succeed (R3-15).
    std::unique_ptr<QRhiBuffer> camera(
        rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, 144));
    std::unique_ptr<QRhiBuffer> quad(
        rhi->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer, 16 * sizeof(float)));
    if (!camera->create() || !quad->create()) {
      throw Error("render", "GPU buffer allocation failed");
    }
    std::unique_ptr<QRhiSampler> sampler(rhi->newSampler(
        QRhiSampler::Linear, QRhiSampler::Linear, QRhiSampler::None, QRhiSampler::Repeat,
        QRhiSampler::Repeat));
    if (!sampler->create()) {
      throw Error("render", "Surface sampler creation failed");
    }
    std::unique_ptr<QRhiTexture> whiteTexture(rhi->newTexture(QRhiTexture::RGBA8, {1, 1}));
    if (!whiteTexture->create()) {
      throw Error("render", "Surface texture creation failed");
    }
    std::unique_ptr<QRhiTexture> shadowTexture(
        rhi->newTexture(QRhiTexture::D32F, {1024, 1024}, 1, QRhiTexture::RenderTarget));
    if (!shadowTexture->create()) {
      throw Error("render", "Shadow depth texture unavailable");
    }
    std::unique_ptr<QRhiSampler> shadowSampler(rhi->newSampler(
        QRhiSampler::Linear, QRhiSampler::Linear, QRhiSampler::None, QRhiSampler::ClampToEdge,
        QRhiSampler::ClampToEdge));
    shadowSampler->setTextureCompareOp(QRhiSampler::LessOrEqual);
    if (!shadowSampler->create()) {
      throw Error("render", "Shadow sampler unavailable");
    }
    QRhiTextureRenderTargetDescription shadowDescription;
    shadowDescription.setDepthTexture(shadowTexture.get());
    std::unique_ptr<QRhiTextureRenderTarget> shadowTarget(
        rhi->newTextureRenderTarget(shadowDescription));
    std::unique_ptr<QRhiRenderPassDescriptor> shadowPass(
        shadowTarget->newCompatibleRenderPassDescriptor());
    shadowTarget->setRenderPassDescriptor(shadowPass.get());
    if (!shadowTarget->create()) {
      throw Error("render", "Shadow target unavailable");
    }
    std::unique_ptr<QRhiShaderResourceBindings> shadowBindings(rhi->newShaderResourceBindings());
    shadowBindings->setBindings({QRhiShaderResourceBinding::uniformBuffer(
        0, QRhiShaderResourceBinding::VertexStage, camera.get())});
    if (!shadowBindings->create()) {
      throw Error("render", "Shadow binding unavailable");
    }
    std::unique_ptr<QRhiGraphicsPipeline> shadowPipeline(rhi->newGraphicsPipeline());
    shadowPipeline->setTopology(QRhiGraphicsPipeline::Triangles);
    shadowPipeline->setDepthTest(true);
    shadowPipeline->setDepthWrite(true);
    shadowPipeline->setShaderStages(
        {{QRhiShaderStage::Vertex, shadowVert_}, {QRhiShaderStage::Fragment, shadowFrag_}});
    QRhiVertexInputLayout shadowLayout;
    shadowLayout.setBindings({{sizeof(Vertex)}});
    shadowLayout.setAttributes({{0, 0, QRhiVertexInputAttribute::Float3, 0}});
    shadowPipeline->setVertexInputLayout(shadowLayout);
    shadowPipeline->setShaderResourceBindings(shadowBindings.get());
    shadowPipeline->setRenderPassDescriptor(shadowPass.get());
    if (!shadowPipeline->create()) {
      throw Error("render", "Shadow pipeline unavailable");
    }
    std::unique_ptr<QRhiShaderResourceBindings> meshBindings(rhi->newShaderResourceBindings());
    meshBindings->setBindings(
        {QRhiShaderResourceBinding::uniformBuffer(
             0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage,
             camera.get()),
         QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage,
                                                   whiteTexture.get(), sampler.get()),
         QRhiShaderResourceBinding::sampledTexture(2, QRhiShaderResourceBinding::FragmentStage,
                                                   shadowTexture.get(), shadowSampler.get())});
    if (!meshBindings->create()) {
      throw Error("render", "GPU binding creation failed");
    }
    std::unique_ptr<QRhiShaderResourceBindings> hudLayoutBindings(
        rhi->newShaderResourceBindings());
    hudLayoutBindings->setBindings({QRhiShaderResourceBinding::sampledTexture(
        1, QRhiShaderResourceBinding::FragmentStage, whiteTexture.get(), sampler.get())});
    if (!hudLayoutBindings->create()) {
      throw Error("render", "HUD layout binding creation failed");
    }

    camera_ = std::move(camera);
    quad_ = std::move(quad);
    sampler_ = std::move(sampler);
    whiteTexture_ = std::move(whiteTexture);
    shadowTexture_ = std::move(shadowTexture);
    shadowSampler_ = std::move(shadowSampler);
    shadowTarget_ = std::move(shadowTarget);
    shadowPass_ = std::move(shadowPass);
    shadowBindings_ = std::move(shadowBindings);
    shadowPipeline_ = std::move(shadowPipeline);
    meshBindings_ = std::move(meshBindings);
    hudLayoutBindings_ = std::move(hudLayoutBindings);
    rhi_ = rhi;
    deviceReady_ = true;
    staticResourcesUploaded_ = false;
    ++stats_.gpuRecreateCount;
    ++stats_.pipelineBuilds; // shadowPipeline_
  }

  void ensureMeshPipeline(QRhi *rhi, QRhiRenderTarget *target) {
    auto *rpDesc = target->renderPassDescriptor();
    const auto format = rpDesc ? rpDesc->serializedFormat() : QVector<quint32>{};
    const int samples = target->sampleCount();
    if (meshPipeline_ && meshPipelineSamples_ == samples && meshPipelineFormat_ == format) {
      return;
    }
    std::unique_ptr<QRhiRenderPassDescriptor> ownedPassDesc(
        rpDesc ? rpDesc->newCompatibleRenderPassDescriptor() : nullptr);
    if (!ownedPassDesc) {
      throw Error("render", "GPU mesh compatible render pass descriptor unavailable");
    }
    std::unique_ptr<QRhiGraphicsPipeline> pipeline(rhi->newGraphicsPipeline());
    pipeline->setTopology(QRhiGraphicsPipeline::Triangles);
    pipeline->setDepthTest(true);
    pipeline->setDepthWrite(true);
    pipeline->setCullMode(QRhiGraphicsPipeline::None);
    pipeline->setSampleCount(samples);
    pipeline->setShaderStages(
        {{QRhiShaderStage::Vertex, meshVert_}, {QRhiShaderStage::Fragment, meshFrag_}});
    QRhiVertexInputLayout layout;
    layout.setBindings({{sizeof(Vertex)}});
    layout.setAttributes({{0, 0, QRhiVertexInputAttribute::Float3, 0},
                          {0, 1, QRhiVertexInputAttribute::Float4, 3 * sizeof(float)},
                          {0, 2, QRhiVertexInputAttribute::Float2, 7 * sizeof(float)}});
    pipeline->setVertexInputLayout(layout);
    pipeline->setShaderResourceBindings(meshBindings_.get());
    pipeline->setRenderPassDescriptor(ownedPassDesc.get());
    if (!pipeline->create()) {
      throw Error("render", "GPU mesh pipeline creation failed");
    }
    meshPipeline_.reset();
    meshPassDesc_ = std::move(ownedPassDesc);
    meshPipeline_ = std::move(pipeline);
    meshPipelineSamples_ = samples;
    meshPipelineFormat_ = format;
    ++stats_.pipelineBuilds;
  }

  void ensureHudPipeline(QRhi *rhi, QRhiRenderTarget *target) {
    auto *rpDesc = target->renderPassDescriptor();
    const auto format = rpDesc ? rpDesc->serializedFormat() : QVector<quint32>{};
    const int samples = target->sampleCount();
    if (hudPipeline_ && hudPipelineSamples_ == samples && hudPipelineFormat_ == format) {
      return;
    }
    std::unique_ptr<QRhiRenderPassDescriptor> ownedPassDesc(
        rpDesc ? rpDesc->newCompatibleRenderPassDescriptor() : nullptr);
    if (!ownedPassDesc) {
      throw Error("render", "HUD compatible render pass descriptor unavailable");
    }
    std::unique_ptr<QRhiGraphicsPipeline> pipeline(rhi->newGraphicsPipeline());
    pipeline->setTopology(QRhiGraphicsPipeline::TriangleStrip);
    pipeline->setSampleCount(samples);
    pipeline->setShaderStages(
        {{QRhiShaderStage::Vertex, hudVert_}, {QRhiShaderStage::Fragment, hudFrag_}});
    QRhiVertexInputLayout layout;
    layout.setBindings({{4 * sizeof(float)}});
    layout.setAttributes({{0, 0, QRhiVertexInputAttribute::Float2, 0},
                          {0, 1, QRhiVertexInputAttribute::Float2, 2 * sizeof(float)}});
    pipeline->setVertexInputLayout(layout);
    // Uses stable whiteTexture_-backed layout SRB and owned compatible render pass
    // descriptor so resizing target/hud_ never rebuilds or dangles hudPipeline_.
    pipeline->setShaderResourceBindings(hudLayoutBindings_.get());
    pipeline->setRenderPassDescriptor(ownedPassDesc.get());
    QRhiGraphicsPipeline::TargetBlend blend;
    blend.enable = true;
    blend.srcColor = QRhiGraphicsPipeline::One;
    blend.dstColor = QRhiGraphicsPipeline::OneMinusSrcAlpha;
    blend.srcAlpha = QRhiGraphicsPipeline::One;
    blend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
    pipeline->setTargetBlends({blend});
    if (!pipeline->create()) {
      throw Error("render", "HUD pipeline creation failed");
    }
    hudPipeline_.reset();
    hudPassDesc_ = std::move(ownedPassDesc);
    hudPipeline_ = std::move(pipeline);
    hudPipelineSamples_ = samples;
    hudPipelineFormat_ = format;
    ++stats_.pipelineBuilds;
  }

  QRhi *rhi_ = nullptr;
  bool deviceReady_ = false;
  bool shadersLoaded_ = false;
  bool staticResourcesUploaded_ = false;
  QShader meshVert_, meshFrag_, shadowVert_, shadowFrag_, hudVert_, hudFrag_;
  // Ordered for reverse destruction safety: buffers/samplers/textures -> pass
  // descriptors -> targets/bindings -> pipelines.
  std::unique_ptr<QRhiBuffer> mesh_, camera_, quad_;
  std::size_t meshVertexCapacity_ = 0;
  std::unique_ptr<QRhiSampler> sampler_, shadowSampler_;
  std::unique_ptr<QRhiTexture> whiteTexture_, shadowTexture_, hud_;
  std::unique_ptr<QRhiRenderPassDescriptor> shadowPass_, meshPassDesc_, hudPassDesc_;
  std::unique_ptr<QRhiTextureRenderTarget> shadowTarget_;
  std::unique_ptr<QRhiShaderResourceBindings> shadowBindings_, meshBindings_, hudLayoutBindings_,
      hudBindings_;
  std::unique_ptr<QRhiGraphicsPipeline> shadowPipeline_, meshPipeline_, hudPipeline_;
  QVector<quint32> meshPipelineFormat_, hudPipelineFormat_;
  int meshPipelineSamples_ = 0;
  int hudPipelineSamples_ = 0;
  QSize hudSize_;
  bool hasCommittedHud_ = false;
  ResolvedHudKey committedHudKey_;
  std::map<std::string, Surface> surfaces_;
  std::size_t decodedPixels_ = 0;
  // Shared with GameViewport/EditorController so replacement invalidates cached surfaces.
  std::shared_ptr<const RenderModels> boundModels_;
  std::unordered_map<const PreparedModel *, std::vector<bool>> selectedNodesCache_;
  Geometry geometryScratch_;
  EditorOverlayPass3D editorOverlayPass3d_;
  Stats stats_;
};

} // namespace

QImage paintHudTyped(const schema::NativeGameDocument &document, const schema::NativeFrame &frame,
                     QSize size) {
  const auto *widgets = hudWidgets(document);
  if (!widgets || widgets->empty()) {
    QImage image(size, QImage::Format_RGBA8888_Premultiplied);
    image.fill(Qt::transparent);
    return image;
  }
  std::vector<ResolvedHudWidget> resolved;
  resolveHudWidgets(*widgets, hudFrameValues(frame), resolved);
  return paintResolvedHud(resolved, size);
}

// Thread affinity: Qt RHI render thread only (synchronize() runs at Qt Quick's
// GUI-blocked sync point; pick results cross back to the GUI thread via
// pickBridge_ and QMetaObject::invokeMethod with Qt::QueuedConnection).
class GameViewportRenderer final : public QQuickRhiItemRenderer {
public:
  GameViewportRenderer() = default;
  GameViewportRenderer(const GameViewportRenderer &) = delete;
  GameViewportRenderer &operator=(const GameViewportRenderer &) = delete;
  GameViewportRenderer(GameViewportRenderer &&) = delete;
  GameViewportRenderer &operator=(GameViewportRenderer &&) = delete;
  ~GameViewportRenderer() override {
    try {
      drainPendingPicksAsEmpty();
    } catch (...) {
      std::fputs("GameViewportRenderer: suppressed exception during pick teardown\n", stderr);
    }
  }

  static void deliverPickResult(const std::shared_ptr<GameViewport::PickBridge> &bridge,
                                std::optional<std::string> picked, quint64 requestId = 0,
                                bool tagged = false) {
    if (!bridge) {
      return;
    }
    const QString id = picked ? QString::fromStdString(*picked) : QString{};
    // Hold bridge->mutex across queued enqueue so ~GameViewport() cannot destroy
    // the QObject receiver between checking viewport and posting the event (R3-18).
    std::scoped_lock lock(bridge->mutex);
    GameViewport *rawTarget = bridge->viewport;
    if (!rawTarget) {
      return;
    }
    QPointer<GameViewport> guardedTarget(rawTarget);
    QMetaObject::invokeMethod(
        rawTarget,
        [guardedTarget, id, requestId, tagged]() {
          if (guardedTarget) {
            if (tagged) {
              emit guardedTarget->entityPickedTagged(requestId, id);
            } else {
              emit guardedTarget->entityPicked(id);
            }
          }
        },
        Qt::QueuedConnection);
  }

private:
  // Shared with GameViewport so async pick callbacks cannot race with GUI-side
  // viewport destruction.
  std::shared_ptr<GameViewport::PickBridge> pickBridge_;
  std::deque<GameViewport::PickRequest> pendingPicks_;
  // Shared immutable document snapshot from GameViewport (R3-1 / R4-19).
  std::shared_ptr<const schema::NativeGameDocument> document_ = emptyDocumentSnapshot();
  std::uint64_t documentRevision_ = 0;
  std::uint64_t documentContentRevision_ = 0;
  std::uint64_t documentSnapshotSyncCount_ = 0;
  std::uint64_t mailboxRevision_ = 0;
  std::uint32_t presentationMatchEpoch_ = 0;
  // Shared immutable snapshot read from FrameMailbox at synchronize().
  std::shared_ptr<const schema::NativeFrame> framePtr_;
  std::uint64_t framePublicationSerial_ = 0;
  std::int64_t lastFrameGeneration_ = -1;
  std::string lastFrameSceneId_;
  // Cached environment-augmented 3D frame for incomplete frames lacking
  // frame.environment (keyed by monotonic revisions/serials to avoid pointer ABA; R3-5).
  std::uint64_t cachedEnvMailboxRev_ = 0;
  std::uint64_t cachedEnvFrameSerial_ = 0;
  bool cachedEnvHasFrame_ = false;
  std::uint64_t cachedEnvDocRev_ = 0;
  std::uint64_t cachedEnvDocContentRev_ = 0;
  std::string cachedEnvSceneId_;
  bool cachedEnvFrameValid_ = false;
  schema::NativeFrame3D cachedEnvFrame_;

  RenderReport report_;
  std::uint64_t reportSerial_ = 0;
  std::uint64_t syncedReportSerial_ = 0;
  std::uint64_t reportSyncCopies_ = 0;
  std::string backendName_;
  std::string deviceName_;
  std::shared_ptr<const RenderModels> models_;
  std::shared_ptr<const RenderImages> images_;
  std::shared_ptr<const RenderFonts> fonts_;
  Scene3D scene3d_;
  std::unique_ptr<Scene2D> scene2d_;
  std::uint64_t scene2dRecreateCount_ = 0;
  Fallback3D fallback3d_;
  EditorOverlayState editorOverlay_;
  RenderProfile renderProfile_ = makeRenderProfile(RenderProfilePreset::DesktopHigh);
  bool suspended_ = false;
  std::uint64_t appliedSuspendRevision_ = 0;
  std::uint64_t appliedPresentationResetRevision_ = 0;
  std::uint64_t presentationResets_ = 0;

  static constexpr int kMaxTransientRenderRetries = 3;
  int transientRetryCount_ = 0;
  std::uint64_t totalTransientRetries_ = 0;
  bool transientRetryPending_ = false;
  QString error_;
  std::string lastErrorCode_;
  QRhi *deviceRhi_ = nullptr;

  void clearEnvFrameCache() noexcept {
    cachedEnvFrameValid_ = false;
    cachedEnvMailboxRev_ = 0;
    cachedEnvFrameSerial_ = 0;
    cachedEnvHasFrame_ = false;
    cachedEnvDocRev_ = 0;
    cachedEnvDocContentRev_ = 0;
    cachedEnvSceneId_.clear();
  }

  void clearRecoverableError() noexcept {
    error_.clear();
    lastErrorCode_.clear();
    transientRetryCount_ = 0;
    transientRetryPending_ = false;
  }

  void handleRenderException(const std::string &code, const char *message) {
    drainPendingPicksAsEmpty();
    error_ = QString::fromUtf8(message);
    lastErrorCode_ = code;
    if (code == "render" && transientRetryCount_ < kMaxTransientRenderRetries) {
      ++transientRetryCount_;
      ++totalTransientRetries_;
      transientRetryPending_ = true;
      // Schedule explicit retry frame even when the editor/player is idle (R3-17).
      update();
    } else {
      transientRetryPending_ = false;
    }
  }

  void releaseGpuResources() noexcept {
    try {
      drainPendingPicksAsEmpty();
    } catch (...) {
      std::fputs("GameViewportRenderer: suppressed exception draining picks on suspend\n", stderr);
    }
    scene3d_.suspendGpuResources();
    scene2d_.reset();
    fallback3d_.releaseResources();
    clearEnvFrameCache();
    deviceRhi_ = nullptr;
  }

  void clearTransientPresentationState(bool dropCurrentFrame) {
    clearEnvFrameCache();
    if (dropCurrentFrame) {
      framePtr_.reset();
      framePublicationSerial_ = 0;
      lastFrameGeneration_ = -1;
      lastFrameSceneId_.clear();
    }
    drainPendingPicksAsEmpty();
    scene3d_.clearTransientPresentationState();
    ++presentationResets_;
  }

  void initialize(QRhiCommandBuffer *) override {
    if (suspended_) {
      return;
    }
    auto *currentRhi = rhi();
    if (!currentRhi) {
      return;
    }
    if (deviceRhi_ == currentRhi) {
      return;
    }
    if (deviceRhi_ != nullptr) {
      fallback3d_.releaseResources();
      scene2d_.reset();
    }
    deviceRhi_ = currentRhi;
    backendName_ = std::to_string(static_cast<int>(currentRhi->backend()));
    deviceName_ = currentRhi->driverInfo().deviceName.toStdString();
    report_ = RenderReport{};
    report_.backend = backendName_;
    report_.device = deviceName_;
    ++reportSerial_;
    clearRecoverableError();
  }

  void drainPendingPicksAsEmpty() {
    if (pendingPicks_.empty()) {
      return;
    }
    auto picks = std::move(pendingPicks_);
    pendingPicks_.clear();
    for (const auto &req : picks) {
      deliverPickResult(pickBridge_, std::nullopt, req.requestId, req.tagged);
    }
  }

  void processPendingPicks3D(QRhiCommandBuffer *cb, QSize pixelSize,
                             const schema::NativeGame3dDocument &doc3d,
                             const schema::NativeFrame3D &frame3d) {
    if (pendingPicks_.empty()) {
      return;
    }
    auto picks = std::move(pendingPicks_);
    pendingPicks_.clear();
    auto bridge = pickBridge_;
    for (const auto &req : picks) {
      int px = 0;
      int py = 0;
      if (pixelSize.width() <= 0 || pixelSize.height() <= 0) {
        deliverPickResult(bridge, std::nullopt, req.requestId, req.tagged);
        continue;
      }
      if (req.itemWidth > 0.0F && req.itemHeight > 0.0F) {
        if (req.x < 0.0F || req.y < 0.0F || req.x >= req.itemWidth || req.y >= req.itemHeight) {
          deliverPickResult(bridge, std::nullopt, req.requestId, req.tagged);
          continue;
        }
        const double sx = static_cast<double>(pixelSize.width()) / req.itemWidth;
        const double sy = static_cast<double>(pixelSize.height()) / req.itemHeight;
        px = std::clamp(static_cast<int>(std::floor(static_cast<double>(req.x) * sx)), 0,
                        pixelSize.width() - 1);
        py = std::clamp(static_cast<int>(std::floor(static_cast<double>(req.y) * sy)), 0,
                        pixelSize.height() - 1);
      } else {
        if (req.x < 0.0F || req.y < 0.0F || req.x >= static_cast<float>(pixelSize.width()) ||
            req.y >= static_cast<float>(pixelSize.height())) {
          deliverPickResult(bridge, std::nullopt, req.requestId, req.tagged);
          continue;
        }
        px = std::clamp(static_cast<int>(std::floor(req.x)), 0, pixelSize.width() - 1);
        py = std::clamp(static_cast<int>(std::floor(req.y)), 0, pixelSize.height() - 1);
      }
      const quint64 requestId = req.requestId;
      const bool tagged = req.tagged;
      try {
        if (rhi()->isRecordingFrame()) {
          scene3d_.requestPickInFrame(
              rhi(), cb, pixelSize, doc3d, frame3d, models_, images_, px, py,
              [bridge, requestId, tagged](std::optional<std::string> picked) {
                deliverPickResult(bridge, std::move(picked), requestId, tagged);
              });
        } else {
          auto picked =
              scene3d_.pickEntity(rhi(), pixelSize, doc3d, frame3d, models_, images_, px, py);
          deliverPickResult(bridge, std::move(picked), requestId, tagged);
        }
      } catch (...) {
        deliverPickResult(bridge, std::nullopt, requestId, tagged);
      }
    }
  }

  void synchronize(QQuickRhiItem *base) override {
    auto *item = static_cast<GameViewport *>(base);
    pickBridge_ = item->pickBridge_;

    // 1. Compute all transition flags once (R3-9).
    const bool profileChanged = (renderProfile_ != item->renderProfile_);
    const bool explicitReset =
        (appliedPresentationResetRevision_ != item->presentationResetRevision_);
    const bool suspendRevChanged = (appliedSuspendRevision_ != item->graphicsSuspendRevision_);
    const bool suspendEdge = suspendRevChanged || (item->graphicsSuspended_ && !suspended_);
    const bool resumeEdge =
        (suspendRevChanged && !item->graphicsSuspended_) || (!item->graphicsSuspended_ && suspended_);
    const bool docContentChanged = (documentContentRevision_ != item->documentContentRevision_);
    const bool docResetChanged = (documentRevision_ != item->documentRevision_);
    const bool mailboxChanged = (mailboxRevision_ != item->mailboxRevision_);
    const bool modelsChanged = (models_ != item->models_);
    const bool imagesChanged = (images_ != item->images_);
    const bool fontsChanged = (fonts_ != item->fonts_);

    if (profileChanged) {
      renderProfile_ = item->renderProfile_;
      scene3d_.setRenderProfile(renderProfile_);
    }

    if (suspendEdge) {
      appliedSuspendRevision_ = item->graphicsSuspendRevision_;
      releaseGpuResources();
      suspended_ = item->graphicsSuspended_;
    } else if (resumeEdge) {
      suspended_ = false;
    }

    // Share immutable document handle once without deep copy (R3-1 / R4-19).
    if (docContentChanged || docResetChanged) {
      document_ = item->typedDocument_ ? item->typedDocument_ : emptyDocumentSnapshot();
      documentContentRevision_ = item->documentContentRevision_;
      documentRevision_ = item->documentRevision_;
      ++documentSnapshotSyncCount_;
      clearEnvFrameCache();
    }

    mailboxRevision_ = item->mailboxRevision_;
    presentationMatchEpoch_ = item->presentationMatchEpoch_;
    models_ = item->models_;
    images_ = item->images_;
    fonts_ = item->fonts_;

    // Read sticky mailbox snapshot atomically with its publication serial (R3-7 / R4-10).
    const auto snapshot =
        item->mailbox_ ? item->mailbox_->latestSnapshot(presentationMatchEpoch_)
                       : FrameMailbox::LatestSnapshot{};
    const auto &nextFrame = snapshot.frame;
    const bool frameIdentityChanged = (nextFrame != framePtr_);

    bool frameTransitionReset = false;
    std::int64_t nextGen = -1;
    std::string_view nextSceneView;
    if (nextFrame) {
      if (frameIdentityChanged || explicitReset || docResetChanged || mailboxChanged ||
          lastFrameGeneration_ < 0) {
        if (const auto *f3 = std::get_if<schema::NativeFrame3D>(nextFrame.get())) {
          nextGen = f3->generation;
          nextSceneView = f3->sceneId;
        } else if (const auto *f2 = std::get_if<schema::NativeFrame2D>(nextFrame.get())) {
          nextGen = f2->generation;
          nextSceneView = f2->sceneId;
        } else {
          nextGen = 0;
        }
        frameTransitionReset =
            (!explicitReset && lastFrameGeneration_ >= 0 &&
             (nextGen != lastFrameGeneration_ || nextSceneView != lastFrameSceneId_));
      }
    }

    // Apply at most one transient presentation reset per synchronize() (R3-9).
    if (explicitReset) {
      appliedPresentationResetRevision_ = item->presentationResetRevision_;
      clearTransientPresentationState(true);
    } else if (docResetChanged || frameTransitionReset) {
      clearTransientPresentationState(false);
    }

    if (nextFrame) {
      if (frameIdentityChanged || explicitReset || docResetChanged || mailboxChanged ||
          lastFrameGeneration_ < 0) {
        lastFrameGeneration_ = nextGen;
        if (lastFrameSceneId_ != nextSceneView) {
          lastFrameSceneId_.assign(nextSceneView.data(), nextSceneView.size());
        }
      }
      framePtr_ = nextFrame;
      framePublicationSerial_ = snapshot.publicationSerial != 0 ? snapshot.publicationSerial : 1U;
    } else {
      framePtr_.reset();
      framePublicationSerial_ = 0;
      lastFrameGeneration_ = -1;
      lastFrameSceneId_.clear();
      clearEnvFrameCache();
    }

    // Unified bounded recovery reset (R3-17): clear errors on genuine configuration/
    // lifecycle recovery transitions, or clear non-render content errors on a new frame.
    // Never reset transient GPU retry count merely because new simulation frames arrive.
    const bool configRecovered = profileChanged || explicitReset || resumeEdge || docResetChanged ||
                                 mailboxChanged || modelsChanged || imagesChanged || fontsChanged;
    if (configRecovered) {
      clearRecoverableError();
    } else if (frameIdentityChanged && !error_.isEmpty() && lastErrorCode_ != "render") {
      clearRecoverableError();
    }

    if (editorOverlay_ != item->editorOverlay_) {
      editorOverlay_ = item->editorOverlay_;
      scene3d_.setEditorOverlay(editorOverlay_);
      if (scene2d_) {
        scene2d_->setEditorOverlay(editorOverlay_);
      }
    }

    // Transfer pending pick requests in one bounded batch AFTER resets; deliver
    // dropped cancellations outside the queue lock (R3-18).
    std::deque<GameViewport::PickRequest> incomingPicks;
    if (pickBridge_) {
      std::scoped_lock lock(pickBridge_->mutex);
      incomingPicks.swap(pickBridge_->pendingPicks);
    }
    std::vector<GameViewport::PickRequest> dropped;
    for (const auto &req : incomingPicks) {
      if (suspended_ || req.presentationResetRevision < appliedPresentationResetRevision_ ||
          req.documentRevision < documentRevision_) {
        dropped.push_back(req);
        continue;
      }
      if (pendingPicks_.size() >= GameViewport::PickBridge::kMaxPendingPicks) {
        dropped.push_back(pendingPicks_.front());
        pendingPicks_.pop_front();
      }
      pendingPicks_.push_back(req);
    }
    for (const auto &req : dropped) {
      deliverPickResult(pickBridge_, std::nullopt, req.requestId, req.tagged);
    }

    // Mirror state back to GUI item; only copy RenderReport when completed serial changed (R3-8).
    item->error_ = error_;
    item->retryingRenderError_ = transientRetryPending_;
    if (syncedReportSerial_ != reportSerial_) {
      item->typedReport_ = report_;
      syncedReportSerial_ = reportSerial_;
      ++reportSyncCopies_;
    }
    const bool scene2dHasGpu = scene2d_ != nullptr && scene2d_->stats().pipelineBuilds > 0;
    item->gpuRecreateCount_ =
        fallback3d_.gpuRecreateCount() + scene3d_.gpuRecreateCount() + scene2dRecreateCount_;
    item->rendererPresentationResets_ = presentationResets_;
    item->rendererHasGpuResources_ =
        fallback3d_.hasGpuResources() || scene3d_.hasGpuResources() || scene2dHasGpu;
    item->fallback3dHasGpuResources_ = fallback3d_.hasGpuResources();
    item->fallback3dPipelineBuilds_ = fallback3d_.pipelineBuilds();
    item->fallback3dHudUploads_ = fallback3d_.hudUploads();
    item->fallback3dStaticUploads_ = fallback3d_.staticUploads();
    item->fallback3dResidentTextures_ = fallback3d_.residentTextureCount();
    item->scene2dSubmissionCacheHits_ = scene2d_ ? scene2d_->stats().submissionCacheHits : 0U;
    item->documentSnapshotSyncCount_ = documentSnapshotSyncCount_;
    item->reportSyncCopies_ = reportSyncCopies_;
    item->transientRenderRetryCount_ = totalTransientRetries_;
  }

  void render(QRhiCommandBuffer *cb) override {
    if (suspended_) {
      drainPendingPicksAsEmpty();
      return;
    }
    if (transientRetryPending_) {
      transientRetryPending_ = false;
      error_.clear();
    }
    if (deviceRhi_ != rhi()) {
      initialize(cb);
    }
    if (!error_.isEmpty()) {
      drainPendingPicksAsEmpty();
      return;
    }

    const auto renderStart = std::chrono::steady_clock::now();
    const bool gpuTimestampsSupported =
        rhi() != nullptr && rhi()->isFeatureSupported(QRhi::Timestamps);
    const double rawGpuSec =
        (gpuTimestampsSupported && cb != nullptr) ? cb->lastCompletedGpuTime() : 0.0;
    const double gpuFrameMs =
        (std::isfinite(rawGpuSec) && rawGpuSec >= 0.0) ? (rawGpuSec * 1000.0) : 0.0;
    const auto attachTimingExtras = [&](RenderReport &targetReport) {
      const auto renderEnd = std::chrono::steady_clock::now();
      const double renderCpuMs =
          std::chrono::duration<double, std::milli>(renderEnd - renderStart).count();
      targetReport.renderCpuMs =
          (std::isfinite(renderCpuMs) && renderCpuMs >= 0.0) ? renderCpuMs : 0.0;
      targetReport.gpuTimestampsSupported = gpuTimestampsSupported;
      targetReport.gpuFrameMs = (std::isfinite(gpuFrameMs) && gpuFrameMs >= 0.0) ? gpuFrameMs : 0.0;
    };

    try {
      const auto size = renderTarget()->pixelSize();
      const auto &doc = document_ ? *document_ : *emptyDocumentSnapshot();

      // 2D branch: never initializes Fallback3D (R4-13) and passes Scene2DSubmissionKey (R4-10).
      if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&doc)) {
        drainPendingPicksAsEmpty();
        if (!images_) {
          cb->beginPass(renderTarget(), QColor(18, 22, 30), {1.0F, 0});
          cb->endPass();
          report_.backend = backendName_;
          report_.device = deviceName_;
          report_.loading = true;
          attachTimingExtras(report_);
          ++reportSerial_;
          return;
        }
        const schema::NativeFrame2D *f2dPtr =
            framePtr_ ? std::get_if<schema::NativeFrame2D>(framePtr_.get()) : nullptr;
        const schema::NativeFrame2D *f2d = f2dPtr;
        schema::NativeFrame2D fallback2d;
        if (!f2d) {
          fallback2d.omittedFields_.set();
          if (framePtr_) {
            if (const auto *f3d = std::get_if<schema::NativeFrame3D>(framePtr_.get())) {
              fallback2d.tick = f3d->tick;
              fallback2d.score = f3d->score;
              fallback2d.health = f3d->health;
              fallback2d.omittedFields_.reset(0);
              fallback2d.omittedFields_.reset(8);
              fallback2d.omittedFields_.reset(9);
            }
          }
          f2d = &fallback2d;
        }
        const bool newlyCreatedScene2d = !scene2d_;
        if (newlyCreatedScene2d) {
          scene2d_ = std::make_unique<Scene2D>();
          scene2d_->setEditorOverlay(editorOverlay_);
        }
        RenderReport next;
        if (f2dPtr != nullptr) {
          const Scene2DSubmissionKey key{
              .frameIdentity = f2dPtr,
              .frameGeneration = framePublicationSerial_ != 0 ? framePublicationSerial_ : 1U,
              .documentContentRevision = documentContentRevision_,
              .documentRevision = documentRevision_,
          };
          next = scene2d_->renderTyped(rhi(), cb, renderTarget(), *doc2d, *f2d, images_, key);
        } else {
          next = scene2d_->renderTyped(rhi(), cb, renderTarget(), *doc2d, *f2d, images_);
        }
        if (newlyCreatedScene2d && scene2d_->stats().pipelineBuilds > 0) {
          ++scene2dRecreateCount_;
        }
        next.backend = backendName_;
        next.dimension = "2d";
        next.device = deviceName_;
        next.loading = false;
        next.width = size.width();
        next.height = size.height();
        attachTimingExtras(next);
        report_ = std::move(next);
        ++reportSerial_;
        clearRecoverableError();
        return;
      }

      // 3D branch: select Scene3D (PBR) or lazy Fallback3D without unnecessary copies (R3-5 / R3-11).
      static const schema::NativeGame3dDocument emptyDoc3d{};
      const auto &doc3d = std::holds_alternative<schema::NativeGame3dDocument>(doc)
                              ? std::get<schema::NativeGame3dDocument>(doc)
                              : emptyDoc3d;
      static const schema::NativeFrame3D emptyFrame3d = [] {
        schema::NativeFrame3D f;
        f.omittedFields_.set();
        return f;
      }();
      const auto *f3dPtr =
          framePtr_ ? std::get_if<schema::NativeFrame3D>(framePtr_.get()) : nullptr;
      const auto &f3d = f3dPtr ? *f3dPtr : emptyFrame3d;

      const schema::NativeFrame3D *presentationPtr = &f3d;
      if (!f3d.environment.has_value()) {
        std::string_view resolvedSceneId;
        if (const auto *authoredEnv = findActiveSceneEnvironment(doc3d, f3d, resolvedSceneId)) {
          const bool hasFrame = (f3dPtr != nullptr);
          if (!cachedEnvFrameValid_ || cachedEnvMailboxRev_ != mailboxRevision_ ||
              cachedEnvFrameSerial_ != framePublicationSerial_ || cachedEnvHasFrame_ != hasFrame ||
              cachedEnvDocRev_ != documentRevision_ ||
              cachedEnvDocContentRev_ != documentContentRevision_ ||
              cachedEnvSceneId_ != resolvedSceneId) {
            if (hasFrame) {
              cachedEnvFrame_ = *f3dPtr;
            } else {
              // Lightweight empty frame with scene environment (zero entity/particle copies).
              cachedEnvFrame_ = emptyFrame3d;
            }
            cachedEnvFrame_.environment = *authoredEnv;
            cachedEnvMailboxRev_ = mailboxRevision_;
            cachedEnvFrameSerial_ = framePublicationSerial_;
            cachedEnvHasFrame_ = hasFrame;
            cachedEnvDocRev_ = documentRevision_;
            cachedEnvDocContentRev_ = documentContentRevision_;
            cachedEnvSceneId_.assign(resolvedSceneId.data(), resolvedSceneId.size());
            cachedEnvFrameValid_ = true;
          }
          presentationPtr = &cachedEnvFrame_;
        }
      }

      if (presentationPtr->environment.has_value()) {
        if (!models_ || !images_ || !fonts_) {
          drainPendingPicksAsEmpty();
          cb->beginPass(renderTarget(), QColor(18, 22, 30), {1.0F, 0});
          cb->endPass();
          report_.backend = backendName_;
          report_.device = deviceName_;
          report_.loading = true;
          attachTimingExtras(report_);
          ++reportSerial_;
          return;
        }
        auto next = scene3d_.renderTyped(rhi(), cb, renderTarget(), doc3d, *presentationPtr,
                                         models_, images_, fonts_);
        processPendingPicks3D(cb, size, doc3d, *presentationPtr);
        next.backend = backendName_;
        next.device = deviceName_;
        next.loading = false;
        attachTimingExtras(next);
        report_ = std::move(next);
        ++reportSerial_;
        clearRecoverableError();
        return;
      }

      // No-environment 3D fallback branch: lazily allocate Fallback3D only here (R3-11 / R4-13).
      auto next = fallback3d_.render(rhi(), cb, renderTarget(), doc, doc3d, f3d, framePtr_,
                                     models_, editorOverlay_, backendName_, deviceName_);
      processPendingPicks3D(cb, size, doc3d, f3d);
      attachTimingExtras(next);
      report_ = std::move(next);
      ++reportSerial_;
      clearRecoverableError();
    } catch (const Error &error) {
      handleRenderException(error.code, error.what());
    } catch (const std::exception &error) {
      handleRenderException("exception", error.what());
    }
  }
};

GameViewport::GameViewport(QQuickItem *parent)
    : QQuickRhiItem(parent), pickBridge_(std::make_shared<PickBridge>()),
      typedDocument_(emptyDocumentSnapshot()) {
  pickBridge_->viewport = this;
  initializeGameShaders();
  setAcceptedMouseButtons(Qt::LeftButton | Qt::RightButton);
  setAcceptHoverEvents(true);
  setFlag(ItemIsFocusScope);
  setFocus(true);
}

GameViewport::~GameViewport() {
  if (pickBridge_) {
    std::scoped_lock lock(pickBridge_->mutex);
    pickBridge_->viewport = nullptr;
    pickBridge_->pendingPicks.clear();
  }
  releaseLook();
}

void GameViewport::enqueuePickRequest(float x, float y, quint64 requestId, bool tagged) {
  if (!pickBridge_) {
    return;
  }
  if (!std::isfinite(x) || !std::isfinite(y)) {
    GameViewportRenderer::deliverPickResult(pickBridge_, std::nullopt, requestId, tagged);
    return;
  }
  std::optional<PickRequest> evicted;
  {
    std::scoped_lock lock(pickBridge_->mutex);
    if (pickBridge_->pendingPicks.size() >= PickBridge::kMaxPendingPicks) {
      evicted = pickBridge_->pendingPicks.front();
      pickBridge_->pendingPicks.pop_front();
    }
    pickBridge_->pendingPicks.push_back(PickRequest{x, y, static_cast<float>(width()),
                                                    static_cast<float>(height()), requestId, tagged,
                                                    presentationResetRevision_, documentRevision_});
  }
  if (evicted.has_value()) {
    GameViewportRenderer::deliverPickResult(pickBridge_, std::nullopt, evicted->requestId,
                                            evicted->tagged);
  }
  update();
}

void GameViewport::requestPick(float x, float y) { enqueuePickRequest(x, y, 0, false); }

void GameViewport::requestPickTagged(float x, float y, quint64 requestId) {
  enqueuePickRequest(x, y, requestId, true);
}

namespace {

float distancePointToSegment2D(QPointF p, QPointF a, QPointF b) noexcept {
  const double dx = b.x() - a.x();
  const double dy = b.y() - a.y();
  const double lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-8) {
    return static_cast<float>(std::hypot(p.x() - a.x(), p.y() - a.y()));
  }
  const double t = std::clamp(((p.x() - a.x()) * dx + (p.y() - a.y()) * dy) / lenSq, 0.0, 1.0);
  const double projX = a.x() + t * dx;
  const double projY = a.y() + t * dy;
  return static_cast<float>(std::hypot(p.x() - projX, p.y() - projY));
}

struct CameraBasis3D {
  QVector3D right{1.0F, 0.0F, 0.0F};
  QVector3D up{0.0F, 1.0F, 0.0F};
  QVector3D forward{0.0F, 0.0F, -1.0F};
};

CameraBasis3D computeCameraBasis3D(const schema::NativeGameDocument &document,
                                   const std::shared_ptr<const schema::NativeFrame> &framePtr) {
  CameraBasis3D basis;
  const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document);
  if (!doc3d) {
    return basis;
  }
  static const schema::NativeFrame3D emptyFrame3d = [] {
    schema::NativeFrame3D f;
    f.omittedFields_.set();
    return f;
  }();
  const auto *f3dPtr = framePtr ? std::get_if<schema::NativeFrame3D>(framePtr.get()) : nullptr;
  if (!f3dPtr && !doc3d->camera.has_value()) {
    return basis;
  }
  const auto camera = resolveCamera3D(*doc3d, f3dPtr ? *f3dPtr : emptyFrame3d);
  const QVector3D eye = vector3(camera.position);
  const QVector3D target = vector3(camera.target);
  const QVector3D worldUp =
      camera.up.has_value() ? vector3(*camera.up) : QVector3D(0.0F, 1.0F, 0.0F);
  QVector3D fwd = target - eye;
  if (fwd.lengthSquared() <= 1e-8F) {
    return basis;
  }
  fwd.normalize();
  QVector3D right = QVector3D::crossProduct(fwd, worldUp);
  if (right.lengthSquared() <= 1e-8F) {
    right = QVector3D::crossProduct(fwd, QVector3D(0.0F, 0.0F, 1.0F));
    if (right.lengthSquared() <= 1e-8F) {
      right = QVector3D::crossProduct(fwd, QVector3D(1.0F, 0.0F, 0.0F));
    }
  }
  right.normalize();
  basis.right = right;
  basis.up = QVector3D::crossProduct(right, fwd).normalized();
  basis.forward = fwd;
  return basis;
}

std::optional<schema::NativeGame2dTransform>
resolveEntityWorldTransform2D(const schema::NativeFrame2D &frame, std::string_view entityId) {
  if (!frame.omittedFields_.test(14) && !frame.worldTransforms.empty()) {
    if (const auto found = frame.worldTransforms.find(std::string(entityId));
        found != frame.worldTransforms.end()) {
      return found->second;
    }
  }
  std::unordered_map<std::string_view, std::size_t> indexById;
  indexById.reserve(frame.entities.size());
  for (std::size_t i = 0; i < frame.entities.size(); ++i) {
    indexById.emplace(frame.entities[i].id, i);
  }
  const auto startIt = indexById.find(entityId);
  if (startIt == indexById.end()) {
    return std::nullopt;
  }
  std::vector<std::size_t> chain;
  chain.reserve(8);
  std::size_t curIdx = startIt->second;
  while (true) {
    if (chain.size() >= frame.entities.size()) {
      return std::nullopt;
    }
    chain.push_back(curIdx);
    const auto &ent = frame.entities[curIdx];
    if (!ent.parentId.has_value() || ent.parentId->empty()) {
      break;
    }
    const auto parentIt = indexById.find(*ent.parentId);
    if (parentIt == indexById.end()) {
      return std::nullopt;
    }
    curIdx = parentIt->second;
  }
  schema::NativeGame2dTransform world;
  bool hasParent = false;
  for (auto it = chain.rbegin(); it != chain.rend(); ++it) {
    const auto &local = frame.entities[*it].transform;
    if (!hasParent) {
      world = local;
      hasParent = true;
    } else {
      const double angle = world.rotation;
      const double ca = std::cos(angle);
      const double sa = std::sin(angle);
      const double lx = local.x * world.scaleX;
      const double ly = local.y * world.scaleY;
      world.x += ca * lx - sa * ly;
      world.y += sa * lx + ca * ly;
      world.rotation += local.rotation;
      world.scaleX *= local.scaleX;
      world.scaleY *= local.scaleY;
    }
  }
  return world;
}

// Fast 3D gizmo basis lookup: uses committed frame.worldTransforms directly when
// available instead of rebuilding a scene-wide matrix map (R3-20).
std::optional<EditorGizmoBasis3D>
resolveGizmoBasis3DFast(const schema::NativeFrame3D &frame, const EditorOverlayState &overlay,
                        const QVector3D &cameraPosition) {
  if ((overlay.mask & OverlayGizmo) == 0U || overlay.selectedEntityId.empty()) {
    return std::nullopt;
  }
  if (!frame.omittedFields_.test(schema::NativeFrame3D::kOmitted_worldTransforms) &&
      !frame.worldTransforms.empty()) {
    const auto wtIt = frame.worldTransforms.find(overlay.selectedEntityId);
    if (wtIt != frame.worldTransforms.end()) {
      const auto &wt = wtIt->second;
      EditorGizmoBasis3D basis;
      basis.origin = vector3(wt.position);
      const float dist = std::max(0.5F, (cameraPosition - basis.origin).length());
      basis.scale = std::clamp(dist * 0.16F, 0.35F, 12.0F);
      if (overlay.coordinateSpace == "local") {
        const QQuaternion q =
            QQuaternion(static_cast<float>(wt.rotation[3]), static_cast<float>(wt.rotation[0]),
                        static_cast<float>(wt.rotation[1]), static_cast<float>(wt.rotation[2]))
                .normalized();
        basis.axisX = q.rotatedVector({1.0F, 0.0F, 0.0F}).normalized();
        basis.axisY = q.rotatedVector({0.0F, 1.0F, 0.0F}).normalized();
        basis.axisZ = q.rotatedVector({0.0F, 0.0F, 1.0F}).normalized();
      }
      return basis;
    }
  }
  return EditorOverlayPass3D::computeGizmoBasis(frame, overlay, cameraPosition);
}

} // namespace

void GameViewport::setEditorOverlay(const EditorOverlayState &state) {
  if (editorOverlay_ == state) {
    return;
  }
  editorOverlay_ = state;
  gizmoHitCache_.valid = false;
  update();
}

void GameViewport::setRenderProfile(const RenderProfile &profile) {
  const RenderProfile sanitized = sanitizeRenderProfile(profile);
  if (renderProfile_ == sanitized) {
    return;
  }
  renderProfile_ = sanitized;
  update();
}

void GameViewport::setRenderProfilePreset(RenderProfilePreset preset) {
  setRenderProfile(makeRenderProfile(preset));
}

void GameViewport::suspendGraphics() {
  graphicsSuspended_ = true;
  ++graphicsSuspendRevision_;
  releaseLook();
  if (pickBridge_) {
    std::deque<PickRequest> cancelled;
    {
      std::scoped_lock lock(pickBridge_->mutex);
      cancelled.swap(pickBridge_->pendingPicks);
    }
    for (const auto &req : cancelled) {
      GameViewportRenderer::deliverPickResult(pickBridge_, std::nullopt, req.requestId, req.tagged);
    }
  }
  update();
}

void GameViewport::resumeGraphics() {
  if (!graphicsSuspended_) {
    return;
  }
  graphicsSuspended_ = false;
  ++graphicsResumeRevision_;
  error_.clear();
  retryingRenderError_ = false;
  update();
}

void GameViewport::resetPresentationState(std::uint32_t matchEpoch) {
  if (mailbox_) {
    mailbox_->resetForMatchEpoch(matchEpoch);
  }
  if (pickBridge_) {
    std::deque<PickRequest> cancelled;
    {
      std::scoped_lock lock(pickBridge_->mutex);
      cancelled.swap(pickBridge_->pendingPicks);
    }
    for (const auto &req : cancelled) {
      GameViewportRenderer::deliverPickResult(pickBridge_, std::nullopt, req.requestId, req.tagged);
    }
  }
  presentationMatchEpoch_ = matchEpoch;
  ++presentationResetRevision_;
  error_.clear();
  retryingRenderError_ = false;
  lookDragging_ = false;
  cameraBasisCache_.valid = false;
  gizmoHitCache_.valid = false;
  update();
}

const GameViewport::CameraBasisCache &GameViewport::cachedCameraBasis() const {
  const auto snapshot =
      mailbox_ ? mailbox_->latestSnapshot(presentationMatchEpoch_) : FrameMailbox::LatestSnapshot{};
  const bool hasFrame = (snapshot.frame != nullptr);
  if (cameraBasisCache_.valid && cameraBasisCache_.docRevision == documentRevision_ &&
      cameraBasisCache_.docContentRevision == documentContentRevision_ &&
      cameraBasisCache_.mailboxRevision == mailboxRevision_ &&
      cameraBasisCache_.publicationSerial == snapshot.publicationSerial &&
      cameraBasisCache_.hasFrame == hasFrame) {
    return cameraBasisCache_;
  }
  const auto basis = computeCameraBasis3D(
      typedDocument_ ? *typedDocument_ : *emptyDocumentSnapshot(), snapshot.frame);
  cameraBasisCache_.docRevision = documentRevision_;
  cameraBasisCache_.docContentRevision = documentContentRevision_;
  cameraBasisCache_.mailboxRevision = mailboxRevision_;
  cameraBasisCache_.publicationSerial = snapshot.publicationSerial;
  cameraBasisCache_.hasFrame = hasFrame;
  cameraBasisCache_.right = basis.right;
  cameraBasisCache_.up = basis.up;
  cameraBasisCache_.forward = basis.forward;
  cameraBasisCache_.valid = true;
  return cameraBasisCache_;
}

const GameViewport::GizmoHitCache &GameViewport::cachedGizmoHit() const {
  const auto snapshot =
      mailbox_ ? mailbox_->latestSnapshot(presentationMatchEpoch_) : FrameMailbox::LatestSnapshot{};
  const auto &framePtr = snapshot.frame;
  const bool hasFrame = (framePtr != nullptr);
  const float w = static_cast<float>(width());
  const float h = static_cast<float>(height());
  const double dpr = window() ? std::max(1.0, window()->effectiveDevicePixelRatio()) : 1.0;
  if (gizmoHitCache_.valid && gizmoHitCache_.docRevision == documentRevision_ &&
      gizmoHitCache_.docContentRevision == documentContentRevision_ &&
      gizmoHitCache_.mailboxRevision == mailboxRevision_ &&
      gizmoHitCache_.publicationSerial == snapshot.publicationSerial &&
      gizmoHitCache_.hasFrame == hasFrame &&
      gizmoHitCache_.selectedEntityId == editorOverlay_.selectedEntityId &&
      gizmoHitCache_.transformTool == editorOverlay_.transformTool &&
      gizmoHitCache_.coordinateSpace == editorOverlay_.coordinateSpace &&
      gizmoHitCache_.width == w && gizmoHitCache_.height == h && gizmoHitCache_.dpr == dpr) {
    return gizmoHitCache_;
  }

  gizmoHitCache_ = GizmoHitCache{};
  gizmoHitCache_.docRevision = documentRevision_;
  gizmoHitCache_.docContentRevision = documentContentRevision_;
  gizmoHitCache_.mailboxRevision = mailboxRevision_;
  gizmoHitCache_.publicationSerial = snapshot.publicationSerial;
  gizmoHitCache_.hasFrame = hasFrame;
  gizmoHitCache_.selectedEntityId = editorOverlay_.selectedEntityId;
  gizmoHitCache_.transformTool = editorOverlay_.transformTool;
  gizmoHitCache_.coordinateSpace = editorOverlay_.coordinateSpace;
  gizmoHitCache_.width = w;
  gizmoHitCache_.height = h;
  gizmoHitCache_.dpr = dpr;
  gizmoHitCache_.valid = true;

  if (!framePtr || !typedDocument_ || w <= 0.0F || h <= 0.0F ||
      (editorOverlay_.mask & OverlayGizmo) == 0U || editorOverlay_.selectedEntityId.empty()) {
    return gizmoHitCache_;
  }

  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(typedDocument_.get())) {
    const auto *f3d = std::get_if<schema::NativeFrame3D>(framePtr.get());
    if (!f3d) {
      return gizmoHitCache_;
    }
    const auto camera = resolveCamera3D(*doc3d, *f3d);
    const QVector3D eye = vector3(camera.position);
    const QVector3D target = vector3(camera.target);
    const QVector3D up = camera.up.has_value() ? vector3(*camera.up) : QVector3D(0.0F, 1.0F, 0.0F);
    QMatrix4x4 view;
    QMatrix4x4 projection;
    view.lookAt(eye, target, up);
    projection.perspective(static_cast<float>(camera.fov), w / std::max(1.0F, h),
                           static_cast<float>(camera.near.value_or(0.05)),
                           static_cast<float>(camera.far.value_or(10000.0)));
    const QMatrix4x4 vp = projection * view;

    const auto basis = resolveGizmoBasis3DFast(*f3d, editorOverlay_, eye);
    if (!basis.has_value()) {
      return gizmoHitCache_;
    }
    const auto project3D = [&](const QVector3D &p) -> std::optional<QPointF> {
      const QVector4D clip = vp * QVector4D(p, 1.0F);
      if (clip.w() <= 1e-4F) {
        return std::nullopt;
      }
      const float ndcX = clip.x() / clip.w();
      const float ndcY = clip.y() / clip.w();
      return QPointF((ndcX * 0.5F + 0.5F) * w, (0.5F - ndcY * 0.5F) * h);
    };

    gizmoHitCache_.is2D = false;
    if (editorOverlay_.transformTool == "rotate") {
      constexpr int kSegments = 24;
      const float radius = basis->scale * 0.85F;
      const float step = 2.0F * std::numbers::pi_v<float> / float(kSegments);
      const std::array<std::pair<QVector3D, QVector3D>, 3> planes = {{
          {basis->axisY, basis->axisZ},
          {basis->axisX, basis->axisZ},
          {basis->axisX, basis->axisY},
      }};
      gizmoHitCache_.isRotate = true;
      gizmoHitCache_.hasGeometry = true;
      for (int axis = 0; axis < 3; ++axis) {
        const auto &[u, v] = planes[static_cast<std::size_t>(axis)];
        auto &ring = gizmoHitCache_.rotateRings[static_cast<std::size_t>(axis)];
        ring.reserve(kSegments + 1);
        for (int s = 0; s <= kSegments; ++s) {
          const float ang = step * float(s);
          const QVector3D pt = basis->origin + (u * std::cos(ang) + v * std::sin(ang)) * radius;
          ring.push_back(project3D(pt));
        }
      }
      return gizmoHitCache_;
    }

    const auto originScreen = project3D(basis->origin);
    if (!originScreen.has_value()) {
      return gizmoHitCache_;
    }
    gizmoHitCache_.hasGeometry = true;
    gizmoHitCache_.isRotate = false;
    gizmoHitCache_.originScreen = *originScreen;
    const std::array<QVector3D, 3> axes = {basis->axisX, basis->axisY, basis->axisZ};
    for (int axis = 0; axis < 3; ++axis) {
      gizmoHitCache_.axisTips[static_cast<std::size_t>(axis)] =
          project3D(basis->origin + axes[static_cast<std::size_t>(axis)] * basis->scale);
    }
    return gizmoHitCache_;
  }

  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(typedDocument_.get())) {
    const auto *f2d = std::get_if<schema::NativeFrame2D>(framePtr.get());
    if (!f2d) {
      return gizmoHitCache_;
    }
    double zoom = 1.0;
    double cx = 0.0;
    double cy = 0.0;
    double cameraWidth = 16.0;
    double cameraHeight = 9.0;
    if (doc2d->camera2d.has_value()) {
      const auto &docCam = *doc2d->camera2d;
      if (!docCam.omittedFields_.test(0) && docCam.zoom > 0.0) {
        zoom = docCam.zoom;
      }
      if (!docCam.omittedFields_.test(1) && docCam.width > 0.0) {
        cameraWidth = docCam.width;
      }
      if (!docCam.omittedFields_.test(2) && docCam.height > 0.0) {
        cameraHeight = docCam.height;
      }
    }
    const bool frameHasCamera =
        !f2d->omittedFields_.test(16) &&
        ((!f2d->camera.omittedFields_.test(1) && f2d->camera.width > 0.0) ||
         (!f2d->camera.omittedFields_.test(2) && f2d->camera.height > 0.0) ||
         (!f2d->camera.omittedFields_.test(3) && f2d->camera.x != 0.0) ||
         (!f2d->camera.omittedFields_.test(4) && f2d->camera.y != 0.0) ||
         (!f2d->camera.omittedFields_.test(0) && f2d->camera.zoom > 0.0 &&
          f2d->camera.zoom != 1.0));
    if (frameHasCamera) {
      const auto &cam = f2d->camera;
      if (!cam.omittedFields_.test(0) && cam.zoom > 0.0) {
        zoom = cam.zoom;
      }
      if (!cam.omittedFields_.test(1) && cam.width > 0.0) {
        cameraWidth = cam.width;
      }
      if (!cam.omittedFields_.test(2) && cam.height > 0.0) {
        cameraHeight = cam.height;
      }
      if (!cam.omittedFields_.test(3)) {
        cx = cam.x;
      }
      if (!cam.omittedFields_.test(4)) {
        cy = cam.y;
      }
    }
    const double viewWidth = cameraWidth / zoom;
    const double viewHeight = cameraHeight / zoom;
    const double aspect = double(w) / std::max(1.0, double(h));
    const double worldW = std::max(viewWidth, viewHeight * aspect);
    const double worldH = std::max(viewHeight, viewWidth / aspect);

    const auto transformOpt = resolveEntityWorldTransform2D(*f2d, editorOverlay_.selectedEntityId);
    if (!transformOpt.has_value()) {
      return gizmoHitCache_;
    }
    const auto &t = *transformOpt;
    const auto worldToScreen = [&](double wx, double wy) -> QPointF {
      const double nx = (wx - cx) * 2.0 / worldW;
      const double ny = (wy - cy) * 2.0 / worldH;
      return QPointF((nx * 0.5 + 0.5) * double(w), (0.5 - ny * 0.5) * double(h));
    };
    // Match Scene2D physical-pixel minimum arm length at elevated DPR (R3-20).
    const double physW = std::max(1.0, double(w) * dpr);
    const double physH = std::max(1.0, double(h) * dpr);
    const double pixelWorld = std::max(worldW / physW, worldH / physH);
    const double armLen = std::max(pixelWorld * 56.0, std::min(worldW, worldH) * 0.12);
    const double basisAngle = (editorOverlay_.coordinateSpace == "local") ? t.rotation : 0.0;

    gizmoHitCache_.is2D = true;
    gizmoHitCache_.hasGeometry = true;
    if (editorOverlay_.transformTool == "rotate") {
      constexpr int kSegments = 24;
      const double radius = armLen * 0.85;
      const double step = 2.0 * std::numbers::pi / double(kSegments);
      gizmoHitCache_.isRotate = true;
      auto &ring = gizmoHitCache_.rotateRings[0];
      ring.reserve(kSegments + 1);
      for (int s = 0; s <= kSegments; ++s) {
        const double ang = step * double(s);
        ring.push_back(worldToScreen(t.x + std::cos(ang) * radius, t.y + std::sin(ang) * radius));
      }
      return gizmoHitCache_;
    }
    gizmoHitCache_.isRotate = false;
    gizmoHitCache_.originScreen = worldToScreen(t.x, t.y);
    gizmoHitCache_.axisTips[0] =
        worldToScreen(t.x + std::cos(basisAngle) * armLen, t.y + std::sin(basisAngle) * armLen);
    gizmoHitCache_.axisTips[1] =
        worldToScreen(t.x - std::sin(basisAngle) * armLen, t.y + std::cos(basisAngle) * armLen);
    return gizmoHitCache_;
  }
  return gizmoHitCache_;
}

int GameViewport::hitTestGizmoAxis(float x, float y) const {
  constexpr float kHitThresholdPx = 12.0F;
  if (!std::isfinite(x) || !std::isfinite(y) || width() <= 0.0 || height() <= 0.0) {
    return 0;
  }
  if ((editorOverlay_.mask & OverlayGizmo) == 0U || editorOverlay_.selectedEntityId.empty()) {
    return 0;
  }
  const auto &cache = cachedGizmoHit();
  if (!cache.hasGeometry) {
    return 0;
  }
  const QPointF cursor(x, y);

  if (cache.isRotate) {
    if (cache.is2D) {
      const auto &ring = cache.rotateRings[0];
      for (std::size_t i = 1; i < ring.size(); ++i) {
        if (ring[i - 1].has_value() && ring[i].has_value() &&
            distancePointToSegment2D(cursor, *ring[i - 1], *ring[i]) <= kHitThresholdPx) {
          return 3;
        }
      }
      return 0;
    }
    int bestAxis = 0;
    float bestDist = kHitThresholdPx;
    for (int axis = 0; axis < 3; ++axis) {
      const auto &ring = cache.rotateRings[static_cast<std::size_t>(axis)];
      for (std::size_t i = 1; i < ring.size(); ++i) {
        if (ring[i - 1].has_value() && ring[i].has_value()) {
          const float d = distancePointToSegment2D(cursor, *ring[i - 1], *ring[i]);
          if (d <= bestDist) {
            bestDist = d;
            bestAxis = axis + 1;
          }
        }
      }
    }
    return bestAxis;
  }

  constexpr float kOriginDeadZonePx = 10.0F;
  if (std::hypot(cursor.x() - cache.originScreen.x(), cursor.y() - cache.originScreen.y()) <
      kOriginDeadZonePx) {
    return 0;
  }
  if (cache.is2D) {
    if (!cache.axisTips[0].has_value() || !cache.axisTips[1].has_value()) {
      return 0;
    }
    const float distX = distancePointToSegment2D(cursor, cache.originScreen, *cache.axisTips[0]);
    const float distY = distancePointToSegment2D(cursor, cache.originScreen, *cache.axisTips[1]);
    if (distX <= kHitThresholdPx && distX <= distY) {
      return 1;
    }
    if (distY <= kHitThresholdPx) {
      return 2;
    }
    return 0;
  }

  int bestAxis = 0;
  float bestDist = kHitThresholdPx;
  for (int axis = 0; axis < 3; ++axis) {
    const auto &tip = cache.axisTips[static_cast<std::size_t>(axis)];
    if (!tip.has_value()) {
      continue;
    }
    const float d = distancePointToSegment2D(cursor, cache.originScreen, *tip);
    if (d <= bestDist) {
      bestDist = d;
      bestAxis = axis + 1;
    }
  }
  return bestAxis;
}

QVector3D GameViewport::cameraRightAxis() const { return cachedCameraBasis().right; }

QVector3D GameViewport::cameraUpAxis() const { return cachedCameraBasis().up; }

QVector3D GameViewport::cameraForwardAxis() const { return cachedCameraBasis().forward; }

bool GameViewport::acceptsCameraLookTyped(const schema::NativeGameDocument &document) {
  const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&document);
  if (!doc3d) {
    return false;
  }
  if (doc3d->camera.has_value() &&
      std::holds_alternative<schema::NativeGameFirstPersonCamera>(*doc3d->camera)) {
    return true;
  }
  for (const auto &scene : doc3d->scenes) {
    if (scene.activeCameraId.has_value()) {
      return true;
    }
  }
  return false;
}

bool GameViewport::acceptsInput() const { return inputEnabled_ && bool(inputTyped_); }

bool GameViewport::cameraLookInput() const {
  return acceptsInput() &&
         acceptsCameraLookTyped(typedDocument_ ? *typedDocument_ : *emptyDocumentSnapshot());
}

void GameViewport::releaseLook() {
  lookDragging_ = false;
  if (capturedWindow_) {
    capturedWindow_->removeEventFilter(this);
    capturedWindow_->setMouseGrabEnabled(false);
    capturedWindow_.clear();
    unsetCursor();
  }
}

void GameViewport::captureLook() {
  if (capturedWindow_ || !window() || !cameraLookInput()) {
    return;
  }
  window()->setMouseGrabEnabled(true);
  capturedWindow_ = window();
  capturedWindow_->installEventFilter(this);
  setCursor(Qt::BlankCursor);
  const auto center = mapToScene(QPointF(width() / 2, height() / 2));
  QCursor::setPos(capturedWindow_->mapToGlobal(center.toPoint()));
}

void GameViewport::hoverMoveEvent(QHoverEvent *event) {
  if (cameraLookInput() && !lookReleasedByUser_ && window() && window()->isActive()) {
    forceActiveFocus();
    captureLook();
  }
  event->ignore();
}

bool GameViewport::eventFilter(QObject *watched, QEvent *event) {
  if (capturedWindow_ && watched == capturedWindow_) {
    if (event->type() == QEvent::WindowDeactivate) {
      releaseLook();
    } else if (event->type() == QEvent::MouseMove) {
      const auto *mouse = static_cast<QMouseEvent *>(event);
      const auto center = mapToScene(QPointF(width() / 2, height() / 2));
      const auto delta = mouse->position() - center;
      if (!delta.isNull() && cameraLookInput()) {
        TickInput input;
        input.look = schema::NativeGame2dVector{.x = delta.x(), .y = delta.y()};
        inputTyped_(input);
        QCursor::setPos(capturedWindow_->mapToGlobal(center.toPoint()));
      }
      return true;
    }
  }
  return QQuickRhiItem::eventFilter(watched, event);
}

void GameViewport::setDocumentTyped(schema::NativeGameDocument document, bool resetPresentation) {
  setDocumentTyped(std::make_shared<const schema::NativeGameDocument>(std::move(document)),
                   resetPresentation);
}

void GameViewport::setDocumentTyped(std::shared_ptr<const schema::NativeGameDocument> document,
                                    bool resetPresentation) {
  auto next = document ? std::move(document) : emptyDocumentSnapshot();
  const bool identityChanged = (next != typedDocument_);
  if (identityChanged) {
    typedDocument_ = std::move(next);
    ++documentContentRevision_;
    cameraBasisCache_.valid = false;
    gizmoHitCache_.valid = false;
  }
  if (resetPresentation) {
    ++documentRevision_;
  }
  if (!cameraLookInput()) {
    releaseLook();
  }
  if (identityChanged || resetPresentation) {
    update();
  }
}

void GameViewport::setMailbox(std::shared_ptr<FrameMailbox> mailbox) {
  if (mailbox_ != mailbox) {
    mailbox_ = std::move(mailbox);
    presentationMatchEpoch_ = 0;
    ++mailboxRevision_;
    cameraBasisCache_.valid = false;
    gizmoHitCache_.valid = false;
  }
  update();
}

std::shared_ptr<const schema::NativeFrame> GameViewport::latestFrameShared() const {
  return mailbox_ ? mailbox_->latestTyped(presentationMatchEpoch_) : nullptr;
}

std::optional<schema::NativeFrame> GameViewport::frameTyped() const {
  const auto value = latestFrameShared();
  if (!value) {
    return std::nullopt;
  }
  return *value;
}

QQuickRhiItemRenderer *GameViewport::createRenderer() {
  // NOLINT(cppcoreguidelines-owning-memory): QQuickRhiItem takes ownership of the returned renderer.
  return new GameViewportRenderer;
}

std::optional<std::string> GameViewport::actionAt(QPointF position) const {
  const auto *widgets =
      hudWidgets(typedDocument_ ? *typedDocument_ : *emptyDocumentSnapshot());
  if (!widgets) {
    return std::nullopt;
  }
  for (const auto &widget : *widgets) {
    if (const auto *button = std::get_if<schema::NativeGameHudWidgetButton>(&widget)) {
      if (boundsRect(button->bounds, size()).contains(position)) {
        return button->action;
      }
    }
  }
  return std::nullopt;
}

void GameViewport::mousePressEvent(QMouseEvent *event) {
  if (!acceptsInput()) {
    event->ignore();
    return;
  }
  if (const auto action = actionAt(event->position())) {
    forceActiveFocus();
    TickInput input;
    input.actions[*action] = true;
    inputTyped_(input);
    event->accept();
    return;
  }
  if (cameraLookInput()) {
    forceActiveFocus();
    previousPointer_ = event->position();
    if (event->button() == Qt::RightButton) {
      lookDragging_ = true;
    } else if (event->button() == Qt::LeftButton) {
      if (capturedWindow_) {
        TickInput input;
        input.extras.emplace("mouse", schema::OpaqueJson{"\"MouseLeft\""});
        input.extras.emplace("pressed", schema::OpaqueJson{"true"});
        inputTyped_(input);
      }
      lookReleasedByUser_ = false;
      captureLook();
    }
    event->accept();
    return;
  }
  forceActiveFocus();
  if (event->button() == Qt::LeftButton) {
    TickInput input;
    input.extras.emplace("mouse", schema::OpaqueJson{"\"MouseLeft\""});
    input.extras.emplace("pressed", schema::OpaqueJson{"true"});
    inputTyped_(input);
  }
  event->accept();
}

void GameViewport::mouseMoveEvent(QMouseEvent *event) {
  if (lookDragging_ && cameraLookInput()) {
    const auto delta = event->position() - previousPointer_;
    previousPointer_ = event->position();
    TickInput input;
    input.look = schema::NativeGame2dVector{.x = delta.x(), .y = delta.y()};
    inputTyped_(input);
    event->accept();
    return;
  }
  event->ignore();
}

void GameViewport::mouseReleaseEvent(QMouseEvent *event) {
  if (!acceptsInput()) {
    lookDragging_ = false;
    event->ignore();
    return;
  }
  if (event->button() == Qt::RightButton) {
    lookDragging_ = false;
  } else if (event->button() == Qt::LeftButton) {
    TickInput input;
    input.extras.emplace("mouse", schema::OpaqueJson{"\"MouseLeft\""});
    input.extras.emplace("pressed", schema::OpaqueJson{"false"});
    inputTyped_(input);
  }
  event->accept();
}

void GameViewport::keyPressEvent(QKeyEvent *event) {
  if (!acceptsInput()) {
    event->ignore();
    return;
  }
  if (event->key() == Qt::Key_Escape && (capturedWindow_ || lookDragging_)) {
    lookReleasedByUser_ = true;
    releaseLook();
    event->accept();
    return;
  }
  if (event->isAutoRepeat()) {
    event->accept();
    return;
  }
  TickInput input;
  input.extras.emplace("key", schema::OpaqueJson{std::to_string(event->key())});
  input.extras.emplace("pressed", schema::OpaqueJson{"true"});
  inputTyped_(input);
  event->accept();
}

void GameViewport::keyReleaseEvent(QKeyEvent *event) {
  if (!acceptsInput()) {
    event->ignore();
    return;
  }
  if (event->isAutoRepeat()) {
    event->accept();
    return;
  }
  TickInput input;
  input.extras.emplace("key", schema::OpaqueJson{std::to_string(event->key())});
  input.extras.emplace("pressed", schema::OpaqueJson{"false"});
  inputTyped_(input);
  event->accept();
}

} // namespace nodetool::game
