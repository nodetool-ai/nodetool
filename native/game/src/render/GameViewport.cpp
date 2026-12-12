#include "GameViewport.h"
#include "EditorOverlayPass3D.h"
#include "SelectedModelNodes.h"
#include <QBuffer>
#include <QCursor>
#include <QFile>
#include <QFont>
#include <QImageReader>
#include <QKeyEvent>
#include <QMatrix4x4>
#include <QMetaObject>
#include <QMouseEvent>
#include <QPainter>
#include <QQuaternion>
#include <QQuickWindow>
#include <QVector3D>
#include <QVector4D>
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <numbers>
#include <rhi/qrhi.h>
#include <rhi/qshader.h>
#include <string_view>
#include <utility>
#include <vector>

static void initializeGameShaders() {
  Q_INIT_RESOURCE(game_shaders);
  Q_INIT_RESOURCE(game_pbr_shaders);
}
namespace nodetool::game {
namespace {
struct Vertex {
  float x, y, z, r, g, b, a, u = 0, v = 0;
};
struct Draw {
  int offset = 0, count = 0;
  std::string texture;
};
struct Geometry {
  std::vector<Vertex> vertices;
  std::vector<Draw> draws;
};
constexpr int MaxVertices = 1'000'000;
QVector3D vector3(const std::array<double, 3> &value) {
  return {static_cast<float>(value[0]), static_cast<float>(value[1]), static_cast<float>(value[2])};
}
QShader shader(const QString &path) {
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
QMatrix4x4 transform(const schema::NativeGameTransform &value) {
  QMatrix4x4 m;
  m.translate(vector3(value.position));
  m.rotate(QQuaternion(static_cast<float>(value.rotation[3]), static_cast<float>(value.rotation[0]),
                       static_cast<float>(value.rotation[1]),
                       static_cast<float>(value.rotation[2])));
  m.scale(vector3(value.scale));
  return m;
}
QVector3D transformNormal(const QMatrix4x4 &matrix, QVector3D normal) {
  const auto value = matrix.normalMatrix();
  return {value(0, 0) * normal.x() + value(0, 1) * normal.y() + value(0, 2) * normal.z(),
          value(1, 0) * normal.x() + value(1, 1) * normal.y() + value(1, 2) * normal.z(),
          value(2, 0) * normal.x() + value(2, 1) * normal.y() + value(2, 2) * normal.z()};
}
void triangle(std::vector<Vertex> &out, const QMatrix4x4 &model, QVector3D a, QVector3D b,
              QVector3D c, const std::array<float, 4> &color) {
  if (out.size() + 3 > MaxVertices) {
    throw Error("resource_limit", "Render vertex budget exceeded");
  }
  const auto normal = QVector3D::normal(model.map(b) - model.map(a), model.map(c) - model.map(a));
  const float light =
      0.35F + 0.65F * std::max(0.0F, QVector3D::dotProduct(
                                         normal, QVector3D(0.4F, 0.8F, 0.5F).normalized()));
  for (const auto &point : {a, b, c}) {
    const auto p = model.map(point);
    out.push_back(
        {p.x(), p.y(), p.z(), color[0] * light, color[1] * light, color[2] * light, color[3]});
  }
}
Geometry geometry(const schema::NativeFrame3D &frame,
                  const std::shared_ptr<const RenderModels> &models) {
  Geometry result;
  auto &out = result.vertices;
  for (const auto &entity : frame.entities) {
    if (!entity.visual.has_value()) {
      continue;
    }
    const auto entityTransform = transform(entity.transform);
    if (const auto *vis = std::get_if<schema::NativeFrameEntity3DVisualModel>(&*entity.visual)) {
      if (!models) {
        throw Error("asset", "Prepared model cache unavailable");
      }
      const auto &id = vis->assetId;
      const auto found = models->find(id);
      if (found == models->end()) {
        throw Error("asset", "Model not prepared: " + id);
      }
      const auto &asset = *found->second;
      const auto animationIndex =
          static_cast<std::size_t>(std::max<int64_t>(0, vis->animation.value_or(0)));
      const auto pose =
          sampleModel(asset, animationIndex, static_cast<double>(frame.tick) / 60.0, true);
      const auto selectedNodes = selectedModelNodes(asset);
      for (std::size_t nodeIndex = 0; nodeIndex < asset.nodes.size(); ++nodeIndex) {
        const auto &node = asset.nodes[nodeIndex];
        if (!selectedNodes[nodeIndex] || node.mesh < 0) {
          continue;
        }
        const auto &matrix = pose.world.at(nodeIndex);
        QMatrix4x4 nodeMatrix(matrix.data());
        nodeMatrix = nodeMatrix.transposed();
        for (const auto &primitive : asset.meshes.at(node.mesh)) {
          const int first = int(out.size());
          ModelMaterial material;
          if (primitive.material >= 0) {
            material = asset.materials.at(primitive.material);
          }
          const auto model = entityTransform * nodeMatrix;
          for (const auto index : primitive.indices) {
            if (out.size() >= MaxVertices) {
              throw Error("resource_limit", "Render vertex budget exceeded");
            }
            const auto &vertex = primitive.vertices.at(index);
            QVector3D p(vertex.position[0], vertex.position[1], vertex.position[2]);
            QVector3D normal(vertex.normal[0], vertex.normal[1], vertex.normal[2]);
            if (node.skin >= 0) {
              QVector3D skinned, skinnedNormal;
              for (int joint = 0; joint < 4; ++joint) {
                if (vertex.weights[joint] <= 0) {
                  continue;
                }
                const auto &skinMatrix = pose.joints.at(node.skin).at(vertex.joints[joint]);
                QMatrix4x4 jointMatrix(skinMatrix.data());
                jointMatrix = jointMatrix.transposed();
                skinned += jointMatrix.map(p) * vertex.weights[joint];
                skinnedNormal += transformNormal(jointMatrix, normal) * vertex.weights[joint];
              }
              p = entityTransform.map(skinned);
              normal = transformNormal(entityTransform, skinnedNormal).normalized();
            } else {
              p = model.map(p);
              normal = transformNormal(model, normal).normalized();
            }
            const float light =
                .35F + .65F * std::max(0.F, QVector3D::dotProduct(
                                                normal, QVector3D(.4F, .8F, .5F).normalized()));
            out.push_back({p.x(), p.y(), p.z(), material.color[0] * vertex.color[0] * light,
                           material.color[1] * vertex.color[1] * light,
                           material.color[2] * vertex.color[2] * light,
                           material.color[3] * vertex.color[3], vertex.uv[0], vertex.uv[1]});
          }
          result.draws.push_back(
              {first, int(out.size()) - first,
               material.image >= 0 ? id + ":" + std::to_string(material.image) : ""});
        }
      }
      continue;
    }
    const auto *prim = std::get_if<schema::NativeGameVisualPrimitive>(&*entity.visual);
    if (!prim) {
      continue;
    }
    const int first = int(out.size());
    const std::array<float, 4> color =
        prim->omittedFields_.test(2) ? std::array<float, 4>{0.6F, 0.7F, 0.9F, 1.0F}
                                     : std::array<float, 4>{static_cast<float>(prim->color[0]),
                                                            static_cast<float>(prim->color[1]),
                                                            static_cast<float>(prim->color[2]),
                                                            static_cast<float>(prim->color[3])};
    auto model = entityTransform;
    model.scale(vector3(prim->size));
    if (prim->shape == schema::NativeGameVisualPrimitiveShape::Box) {
      const std::array<QVector3D, 8> p = {
          QVector3D(-.5F, -.5F, -.5F), {.5F, -.5F, -.5F}, {.5F, .5F, -.5F}, {-.5F, .5F, -.5F},
          {-.5F, -.5F, .5F},           {.5F, -.5F, .5F},  {.5F, .5F, .5F},  {-.5F, .5F, .5F}};
      constexpr int index[] = {0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
                               3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5};
      for (int i = 0; i < 36; i += 3) {
        triangle(out, model, p[index[i]], p[index[i + 1]], p[index[i + 2]], color);
      }
    } else {
      const bool capsule = prim->shape == schema::NativeGameVisualPrimitiveShape::Capsule;
      constexpr int rings = 16, segments = 24;
      const auto point = [&](int ring, int segment) {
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
          triangle(out, model, point(y, x), point(y + 1, x), point(y + 1, x + 1), color);
          triangle(out, model, point(y, x), point(y + 1, x + 1), point(y, x + 1), color);
        }
      }
    }
    result.draws.push_back({first, int(out.size()) - first, ""});
  }
  return result;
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
    return {static_cast<std::uint64_t>(std::max<int64_t>(0, f3->tick)), f3->score, f3->health};
  }
  if (const auto *f2 = std::get_if<schema::NativeFrame2D>(&frame)) {
    return {static_cast<std::uint64_t>(std::max<int64_t>(0, f2->tick)), f2->score, f2->health};
  }
  return {};
}
QString hudText(QString text, const HudFrameValues &values) {
  text.replace("{tick}", QString::number(values.tick));
  text.replace("{score}", QString::number(values.score));
  text.replace("{health}", QString::number(values.health));
  return text;
}
QRectF bounds(const std::array<double, 4> &b, QSizeF size) {
  return {b[0] * size.width(), b[1] * size.height(), b[2] * size.width(), b[3] * size.height()};
}
} // namespace

QImage paintHudTyped(const schema::NativeGameDocument &document, const schema::NativeFrame &frame,
                     QSize size) {
  QImage image(size, QImage::Format_RGBA8888_Premultiplied);
  image.fill(Qt::transparent);
  const auto *widgets = hudWidgets(document);
  if (!widgets || widgets->empty()) {
    return image;
  }
  const auto values = hudFrameValues(frame);
  QPainter painter(&image);
  painter.setRenderHint(QPainter::Antialiasing);
  painter.setFont(QFont("Sans Serif", 14));
  for (const auto &widget : *widgets) {
    if (const auto *button = std::get_if<schema::NativeGameHudWidgetButton>(&widget)) {
      const auto rect = bounds(button->bounds, size);
      painter.setPen(QColor(155, 163, 178));
      painter.setBrush(QColor(40, 46, 58, 240));
      painter.drawRoundedRect(rect, 4, 4);
      painter.setPen(QColor(244, 246, 250));
      painter.drawText(rect.adjusted(8, 0, -8, 0), Qt::AlignVCenter | Qt::AlignLeft,
                       hudText(QString::fromStdString(button->text), values));
    } else if (const auto *text = std::get_if<schema::NativeGameHudWidgetText>(&widget)) {
      const auto rect = bounds(text->bounds, size);
      painter.setPen(QColor(244, 246, 250));
      painter.drawText(rect.adjusted(8, 0, -8, 0), Qt::AlignVCenter | Qt::AlignLeft,
                       hudText(QString::fromStdString(text->text), values));
    }
  }
  return image;
}

// Thread affinity: Qt RHI render thread only.
// RAII guard returning an unsubmitted QRhiResourceUpdateBatch on exception.
class ViewportBatchGuard {
public:
  explicit ViewportBatchGuard(QRhiResourceUpdateBatch *batch) : batch_(batch) {}
  ~ViewportBatchGuard() {
    if (batch_) {
      batch_->release();
    }
  }
  ViewportBatchGuard(const ViewportBatchGuard &) = delete;
  ViewportBatchGuard &operator=(const ViewportBatchGuard &) = delete;

  [[nodiscard]] QRhiResourceUpdateBatch *get() const noexcept { return batch_; }
  [[nodiscard]] QRhiResourceUpdateBatch *take() noexcept { return std::exchange(batch_, nullptr); }
  QRhiResourceUpdateBatch *operator->() const noexcept { return batch_; }

private:
  QRhiResourceUpdateBatch *batch_ = nullptr;
};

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
      std::fputs("GameViewportRenderer: suppressed exception during pick "
                 "teardown\n",
                 stderr);
    }
  }
  static void deliverPickResult(const std::shared_ptr<GameViewport::PickBridge> &bridge,
                                std::optional<std::string> picked, quint64 requestId = 0,
                                bool tagged = false) {
    if (!bridge) {
      return;
    }
    QPointer<GameViewport> target;
    {
      std::scoped_lock lock(bridge->mutex);
      target = bridge->viewport;
    }
    if (!target) {
      return;
    }
    const QString id = picked ? QString::fromStdString(*picked) : QString{};
    QMetaObject::invokeMethod(
        target,
        [target, id, requestId, tagged]() {
          if (target) {
            if (tagged) {
              emit target->entityPickedTagged(requestId, id);
            } else {
              emit target->entityPicked(id);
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
  schema::NativeGameDocument document_;
  std::uint64_t documentRevision_ = 0;
  std::uint64_t documentContentRevision_ = 0;
  std::uint64_t mailboxRevision_ = 0;
  std::uint32_t presentationMatchEpoch_ = 0;
  // Shared immutable snapshot read from FrameMailbox at synchronize(); shared
  // ownership lets simulation publish newer frames without mutating the frame
  // currently rendered on the Qt RHI render thread.
  std::shared_ptr<const schema::NativeFrame> framePtr_;
  std::shared_ptr<const schema::NativeFrame> previousFramePtr_;
  std::int64_t lastFrameGeneration_ = -1;
  std::string lastFrameSceneId_;
  RenderReport report_;
  std::string backendName_;
  std::string deviceName_;
  std::shared_ptr<const RenderModels> models_;
  std::shared_ptr<const RenderImages> images_;
  std::shared_ptr<const RenderFonts> fonts_;
  Scene3D scene3d_;
  std::unique_ptr<Scene2D> scene2d_;
  EditorOverlayState editorOverlay_;
  EditorOverlayPass3D editorOverlayPass3d_;
  RenderProfile renderProfile_ = makeRenderProfile(RenderProfilePreset::DesktopHigh);
  bool suspended_ = false;
  std::uint64_t appliedSuspendRevision_ = 0;
  std::uint64_t appliedResumeRevision_ = 0;
  std::uint64_t appliedPresentationResetRevision_ = 0;
  std::uint64_t gpuRecreateCount_ = 0;
  std::uint64_t presentationResets_ = 0;
  static constexpr int kMaxTransientRenderRetries = 3;
  int transientRetryCount_ = 0;
  bool transientRetryPending_ = false;
  struct Surface {
    std::unique_ptr<QRhiTexture> texture;
    std::unique_ptr<QRhiShaderResourceBindings> bindings;
  };
  std::map<std::string, Surface> surfaces_;
  std::size_t decodedPixels_ = 0;
  QString error_;
  std::unique_ptr<QRhiBuffer> mesh_, camera_, quad_;
  std::unique_ptr<QRhiTexture> hud_;
  std::unique_ptr<QRhiSampler> sampler_, shadowSampler_;
  std::unique_ptr<QRhiTexture> shadowTexture_;
  std::unique_ptr<QRhiTextureRenderTarget> shadowTarget_;
  std::unique_ptr<QRhiRenderPassDescriptor> shadowPass_;
  std::unique_ptr<QRhiShaderResourceBindings> shadowBindings_;
  std::unique_ptr<QRhiGraphicsPipeline> shadowPipeline_;
  std::unique_ptr<QRhiShaderResourceBindings> meshBindings_, hudBindings_;
  std::unique_ptr<QRhiGraphicsPipeline> meshPipeline_, hudPipeline_;
  QSize hudSize_;
  QRhi *previousRhi_ = nullptr;
  int previousSamples_ = 0;
  void releaseGpuResources() noexcept {
    try {
      drainPendingPicksAsEmpty();
    } catch (...) {
      std::fputs("GameViewportRenderer: suppressed exception draining picks on suspend\n", stderr);
    }
    scene3d_.suspendGpuResources();
    scene2d_.reset();
    editorOverlayPass3d_.releaseResources();
    shadowPipeline_.reset();
    shadowBindings_.reset();
    shadowTarget_.reset();
    shadowPass_.reset();
    shadowTexture_.reset();
    shadowSampler_.reset();
    surfaces_.clear();
    decodedPixels_ = 0;
    meshPipeline_.reset();
    hudPipeline_.reset();
    hudBindings_.reset();
    meshBindings_.reset();
    mesh_.reset();
    camera_.reset();
    quad_.reset();
    hud_.reset();
    sampler_.reset();
    hudSize_ = {};
    previousRhi_ = nullptr;
    previousSamples_ = 0;
  }

  void clearTransientPresentationState(bool dropCurrentFrame) {
    previousFramePtr_.reset();
    if (dropCurrentFrame) {
      framePtr_.reset();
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
    if (meshPipeline_ && previousRhi_ == rhi() &&
        previousSamples_ == renderTarget()->sampleCount()) {
      return;
    }
    previousRhi_ = rhi();
    previousSamples_ = renderTarget()->sampleCount();
    try {
      editorOverlayPass3d_.releaseResources();
      shadowPipeline_.reset();
      shadowBindings_.reset();
      shadowTarget_.reset();
      shadowPass_.reset();
      shadowTexture_.reset();
      surfaces_.clear();
      decodedPixels_ = 0;
      meshPipeline_.reset();
      hudPipeline_.reset();
      hudBindings_.reset();
      meshBindings_.reset();
      mesh_.reset(rhi()->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::VertexBuffer,
                                   MaxVertices * sizeof(Vertex)));
      camera_.reset(rhi()->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, 144));
      quad_.reset(
          rhi()->newBuffer(QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer, 16 * sizeof(float)));
      if (!mesh_->create() || !camera_->create() || !quad_->create()) {
        throw Error("render", "GPU buffer allocation failed");
      }
      sampler_.reset(rhi()->newSampler(QRhiSampler::Linear, QRhiSampler::Linear, QRhiSampler::None,
                                       QRhiSampler::Repeat, QRhiSampler::Repeat));
      if (!sampler_->create()) {
        throw Error("render", "Surface sampler creation failed");
      }
      Surface white;
      white.texture.reset(rhi()->newTexture(QRhiTexture::RGBA8, {1, 1}));
      if (!white.texture->create()) {
        throw Error("render", "Surface texture creation failed");
      }
      surfaces_[""] = std::move(white);
      shadowTexture_.reset(
          rhi()->newTexture(QRhiTexture::D32F, {1024, 1024}, 1, QRhiTexture::RenderTarget));
      if (!shadowTexture_->create()) {
        throw Error("render", "Shadow depth texture unavailable");
      }
      shadowSampler_.reset(rhi()->newSampler(QRhiSampler::Linear, QRhiSampler::Linear,
                                             QRhiSampler::None, QRhiSampler::ClampToEdge,
                                             QRhiSampler::ClampToEdge));
      shadowSampler_->setTextureCompareOp(QRhiSampler::LessOrEqual);
      if (!shadowSampler_->create()) {
        throw Error("render", "Shadow sampler unavailable");
      }
      QRhiTextureRenderTargetDescription shadowDescription;
      shadowDescription.setDepthTexture(shadowTexture_.get());
      shadowTarget_.reset(rhi()->newTextureRenderTarget(shadowDescription));
      shadowPass_.reset(shadowTarget_->newCompatibleRenderPassDescriptor());
      shadowTarget_->setRenderPassDescriptor(shadowPass_.get());
      if (!shadowTarget_->create()) {
        throw Error("render", "Shadow target unavailable");
      }
      shadowBindings_.reset(rhi()->newShaderResourceBindings());
      shadowBindings_->setBindings({QRhiShaderResourceBinding::uniformBuffer(
          0, QRhiShaderResourceBinding::VertexStage, camera_.get())});
      if (!shadowBindings_->create()) {
        throw Error("render", "Shadow binding unavailable");
      }
      shadowPipeline_.reset(rhi()->newGraphicsPipeline());
      shadowPipeline_->setTopology(QRhiGraphicsPipeline::Triangles);
      shadowPipeline_->setDepthTest(true);
      shadowPipeline_->setDepthWrite(true);
      shadowPipeline_->setShaderStages(
          {{QRhiShaderStage::Vertex, shader(":/game/shaders/shadow.vert.qsb")},
           {QRhiShaderStage::Fragment, shader(":/game/shaders/shadow.frag.qsb")}});
      QRhiVertexInputLayout shadowLayout;
      shadowLayout.setBindings({{sizeof(Vertex)}});
      shadowLayout.setAttributes({{0, 0, QRhiVertexInputAttribute::Float3, 0}});
      shadowPipeline_->setVertexInputLayout(shadowLayout);
      shadowPipeline_->setShaderResourceBindings(shadowBindings_.get());
      shadowPipeline_->setRenderPassDescriptor(shadowPass_.get());
      if (!shadowPipeline_->create()) {
        throw Error("render", "Shadow pipeline unavailable");
      }
      meshBindings_.reset(rhi()->newShaderResourceBindings());
      meshBindings_->setBindings(
          {QRhiShaderResourceBinding::uniformBuffer(
               0, QRhiShaderResourceBinding::VertexStage | QRhiShaderResourceBinding::FragmentStage,
               camera_.get()),
           QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage,
                                                     surfaces_.at("").texture.get(),
                                                     sampler_.get()),
           QRhiShaderResourceBinding::sampledTexture(2, QRhiShaderResourceBinding::FragmentStage,
                                                     shadowTexture_.get(), shadowSampler_.get())});
      if (!meshBindings_->create()) {
        throw Error("render", "GPU binding creation failed");
      }
      meshPipeline_.reset(rhi()->newGraphicsPipeline());
      meshPipeline_->setTopology(QRhiGraphicsPipeline::Triangles);
      meshPipeline_->setDepthTest(true);
      meshPipeline_->setDepthWrite(true);
      meshPipeline_->setCullMode(QRhiGraphicsPipeline::None);
      meshPipeline_->setSampleCount(renderTarget()->sampleCount());
      meshPipeline_->setShaderStages(
          {{QRhiShaderStage::Vertex, shader(":/game/shaders/mesh.vert.qsb")},
           {QRhiShaderStage::Fragment, shader(":/game/shaders/mesh.frag.qsb")}});
      QRhiVertexInputLayout layout;
      layout.setBindings({{sizeof(Vertex)}});
      layout.setAttributes({{0, 0, QRhiVertexInputAttribute::Float3, 0},
                            {0, 1, QRhiVertexInputAttribute::Float4, 3 * sizeof(float)},
                            {0, 2, QRhiVertexInputAttribute::Float2, 7 * sizeof(float)}});
      meshPipeline_->setVertexInputLayout(layout);
      meshPipeline_->setShaderResourceBindings(meshBindings_.get());
      meshPipeline_->setRenderPassDescriptor(renderTarget()->renderPassDescriptor());
      if (!meshPipeline_->create()) {
        throw Error("render", "GPU mesh pipeline creation failed");
      }
      hudSize_ = {};
      backendName_ = std::to_string(int(rhi()->backend()));
      deviceName_ = rhi()->driverInfo().deviceName.toStdString();
      report_ = RenderReport{};
      report_.backend = backendName_;
      report_.device = deviceName_;
      error_.clear();
      transientRetryCount_ = 0;
      transientRetryPending_ = false;
      ++gpuRecreateCount_;
    } catch (const std::exception &error) {
      error_ = QString::fromUtf8(error.what());
    }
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
      if (req.itemWidth > 0.0F && req.itemHeight > 0.0F) {
        const double sx = static_cast<double>(pixelSize.width()) / req.itemWidth;
        const double sy = static_cast<double>(pixelSize.height()) / req.itemHeight;
        px = static_cast<int>(std::lround(static_cast<double>(req.x) * sx));
        py = static_cast<int>(std::lround(static_cast<double>(req.y) * sy));
      } else {
        px = static_cast<int>(std::lround(req.x));
        py = static_cast<int>(std::lround(req.y));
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
    const auto clearRecoverableError = [&]() {
      error_.clear();
      transientRetryCount_ = 0;
      transientRetryPending_ = false;
    };
    if (renderProfile_ != item->renderProfile_) {
      renderProfile_ = item->renderProfile_;
      scene3d_.setRenderProfile(renderProfile_);
      clearRecoverableError();
    }
    if (appliedPresentationResetRevision_ != item->presentationResetRevision_) {
      appliedPresentationResetRevision_ = item->presentationResetRevision_;
      presentationMatchEpoch_ = item->presentationMatchEpoch_;
      clearTransientPresentationState(true);
      clearRecoverableError();
    }
    if (appliedSuspendRevision_ != item->graphicsSuspendRevision_) {
      appliedSuspendRevision_ = item->graphicsSuspendRevision_;
      releaseGpuResources();
      suspended_ = item->graphicsSuspended_;
      if (!suspended_) {
        clearRecoverableError();
      }
    } else if (item->graphicsSuspended_) {
      if (!suspended_) {
        suspended_ = true;
        releaseGpuResources();
      }
    } else if (suspended_) {
      suspended_ = false;
      clearRecoverableError();
    }
    appliedResumeRevision_ = item->graphicsResumeRevision_;
    if (documentRevision_ != item->documentRevision_ ||
        mailboxRevision_ != item->mailboxRevision_ || images_ != item->images_ ||
        models_ != item->models_ || fonts_ != item->fonts_) {
      clearRecoverableError();
    }
    if (documentContentRevision_ != item->documentContentRevision_) {
      document_ = item->typedDocument_;
      documentContentRevision_ = item->documentContentRevision_;
    }
    if (documentRevision_ != item->documentRevision_) {
      document_ = item->typedDocument_;
      documentRevision_ = item->documentRevision_;
      clearTransientPresentationState(false);
    }
    mailboxRevision_ = item->mailboxRevision_;
    presentationMatchEpoch_ = item->presentationMatchEpoch_;
    models_ = item->models_;
    images_ = item->images_;
    fonts_ = item->fonts_;
    // FrameMailbox::latestTyped() is sticky (non-destructive), so assigning
    // unconditionally preserves the latest published frame across redraws on an
    // active mailbox while clearing framePtr_ whenever the mailbox is
    // disconnected (nullptr), replaced with an empty mailbox, or holds a frame
    // from an older match epoch.
    const auto nextFrame =
        item->mailbox_ ? item->mailbox_->latestTyped(presentationMatchEpoch_) : nullptr;
    if (nextFrame) {
      if (nextFrame != framePtr_) {
        clearRecoverableError();
      }
      std::int64_t nextGen = 0;
      std::string nextScene;
      if (const auto *f3 = std::get_if<schema::NativeFrame3D>(nextFrame.get())) {
        nextGen = f3->generation;
        nextScene = f3->sceneId;
      } else if (const auto *f2 = std::get_if<schema::NativeFrame2D>(nextFrame.get())) {
        nextGen = f2->generation;
        nextScene = f2->sceneId;
      }
      if (lastFrameGeneration_ >= 0 &&
          (nextGen != lastFrameGeneration_ || nextScene != lastFrameSceneId_)) {
        clearTransientPresentationState(false);
      } else if (framePtr_ != nextFrame) {
        previousFramePtr_ = framePtr_;
      }
      lastFrameGeneration_ = nextGen;
      lastFrameSceneId_ = std::move(nextScene);
    } else {
      previousFramePtr_.reset();
      lastFrameGeneration_ = -1;
      lastFrameSceneId_.clear();
    }
    framePtr_ = nextFrame;
    if (editorOverlay_ != item->editorOverlay_) {
      editorOverlay_ = item->editorOverlay_;
      scene3d_.setEditorOverlay(editorOverlay_);
      if (scene2d_) {
        scene2d_->setEditorOverlay(editorOverlay_);
      }
    }
    // Transfer new pick requests AFTER presentation, suspend, document, and
    // generation transitions so picks queued after a reset survive into render().
    std::vector<GameViewport::PickRequest> dropped;
    if (pickBridge_) {
      std::scoped_lock lock(pickBridge_->mutex);
      while (!pickBridge_->pendingPicks.empty()) {
        auto req = pickBridge_->pendingPicks.front();
        pickBridge_->pendingPicks.pop_front();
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
    }
    for (const auto &req : dropped) {
      deliverPickResult(pickBridge_, std::nullopt, req.requestId, req.tagged);
    }
    item->error_ = error_;
    item->typedReport_ = report_;
    item->gpuRecreateCount_ = gpuRecreateCount_ + scene3d_.gpuRecreateCount();
    item->rendererPresentationResets_ = presentationResets_;
    item->rendererHasGpuResources_ = (meshPipeline_ != nullptr) || scene3d_.hasGpuResources();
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
    if (!meshPipeline_ || previousRhi_ != rhi() ||
        previousSamples_ != renderTarget()->sampleCount()) {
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
      if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&document_)) {
        drainPendingPicksAsEmpty();
        if (!images_) {
          cb->beginPass(renderTarget(), QColor(18, 22, 30), {1, 0});
          cb->endPass();
          report_.backend = backendName_;
          report_.device = deviceName_;
          report_.loading = true;
          attachTimingExtras(report_);
          return;
        }
        const schema::NativeFrame2D *f2d =
            framePtr_ ? std::get_if<schema::NativeFrame2D>(framePtr_.get()) : nullptr;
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
        if (!scene2d_) {
          scene2d_ = std::make_unique<Scene2D>();
          scene2d_->setEditorOverlay(editorOverlay_);
        }
        auto next = scene2d_->renderTyped(rhi(), cb, renderTarget(), *doc2d, *f2d, images_);
        next.backend = backendName_;
        next.dimension = "2d";
        next.device = deviceName_;
        next.loading = false;
        next.width = size.width();
        next.height = size.height();
        attachTimingExtras(next);
        report_ = std::move(next);
        error_.clear();
        transientRetryCount_ = 0;
        transientRetryPending_ = false;
        return;
      }
      static const schema::NativeGame3dDocument emptyDoc3d{};
      const auto &doc3d = std::holds_alternative<schema::NativeGame3dDocument>(document_)
                              ? std::get<schema::NativeGame3dDocument>(document_)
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
      schema::NativeFrame3D frameWithSceneEnv;
      if (!f3d.environment.has_value()) {
        const std::string &sceneId = (!f3d.omittedFields_.test(2) && !f3d.sceneId.empty())
                                         ? f3d.sceneId
                                         : doc3d.initialSceneId;
        for (const auto &scene : doc3d.scenes) {
          if (scene.id == sceneId && scene.environment.has_value()) {
            frameWithSceneEnv = f3d;
            frameWithSceneEnv.environment = scene.environment;
            presentationPtr = &frameWithSceneEnv;
            break;
          }
        }
      }
      if (presentationPtr->environment.has_value()) {
        if (!models_ || !images_ || !fonts_) {
          drainPendingPicksAsEmpty();
          cb->beginPass(renderTarget(), QColor(18, 22, 30), {1, 0});
          cb->endPass();
          report_.backend = backendName_;
          report_.device = deviceName_;
          report_.loading = true;
          attachTimingExtras(report_);
          return;
        }
        auto next = scene3d_.renderTyped(rhi(), cb, renderTarget(), doc3d, *presentationPtr,
                                         models_, images_, fonts_);
        processPendingPicks3D(cb, size, doc3d, *presentationPtr);
        next.backend = backendName_;
        next.device = deviceName_;
        next.loading = false;
        report_ = std::move(next);
        error_.clear();
        transientRetryCount_ = 0;
        transientRetryPending_ = false;
        return;
      }
      const auto draw = geometry(f3d, models_);
      const auto &data = draw.vertices;
      ViewportBatchGuard update(rhi()->nextResourceUpdateBatch());
      QImage white(1, 1, QImage::Format_RGBA8888);
      white.fill(Qt::white);
      update->uploadTexture(surfaces_.at("").texture.get(), white);
      if (models_) {
        for (const auto &[id, model] : *models_) {
          for (std::size_t i = 0; i < model->images.size(); ++i) {
            const auto key = id + ":" + std::to_string(i);
            if (surfaces_.contains(key)) {
              continue;
            }
            const auto &bytes = model->images[i].bytes;
            QByteArray encoded(reinterpret_cast<const char *>(bytes.data()), int(bytes.size()));
            QBuffer buffer(&encoded);
            buffer.open(QIODevice::ReadOnly);
            QImageReader reader(&buffer);
            const auto dimensions = reader.size();
            if (!dimensions.isValid() ||
                qint64(dimensions.width()) * dimensions.height() > 16'777'216) {
              throw Error("asset", "Decoded image exceeds pixel budget");
            }
            const auto pixels = std::size_t(dimensions.width()) * std::size_t(dimensions.height());
            if (surfaces_.size() >= 256 || decodedPixels_ + pixels > 64 * 1024 * 1024) {
              throw Error("resource_limit", "Model texture cache exceeds GPU budget");
            }
            const auto image = reader.read().convertToFormat(QImage::Format_RGBA8888);
            if (image.isNull() || qint64(image.width()) * image.height() > 16'777'216) {
              throw Error("asset", "Invalid or over-budget decoded image");
            }
            Surface surface;
            surface.texture.reset(rhi()->newTexture(QRhiTexture::RGBA8, image.size()));
            if (!surface.texture->create()) {
              throw Error("render", "Model texture creation failed");
            }
            surface.bindings.reset(rhi()->newShaderResourceBindings());
            surface.bindings->setBindings({QRhiShaderResourceBinding::uniformBuffer(
                                               0,
                                               QRhiShaderResourceBinding::VertexStage |
                                                   QRhiShaderResourceBinding::FragmentStage,
                                               camera_.get()),
                                           QRhiShaderResourceBinding::sampledTexture(
                                               1, QRhiShaderResourceBinding::FragmentStage,
                                               surface.texture.get(), sampler_.get()),
                                           QRhiShaderResourceBinding::sampledTexture(
                                               2, QRhiShaderResourceBinding::FragmentStage,
                                               shadowTexture_.get(), shadowSampler_.get())});
            if (!surface.bindings->create()) {
              throw Error("render", "Model texture binding failed");
            }
            update->uploadTexture(surface.texture.get(), image);
            surfaces_.emplace(key, std::move(surface));
            decodedPixels_ += pixels;
          }
        }
      }
      QMatrix4x4 view, projection;
      const auto camera = resolveCamera3D(doc3d, f3d);
      const auto up = camera.up.has_value() ? vector3(*camera.up) : QVector3D(0, 1, 0);
      view.lookAt(vector3(camera.position), vector3(camera.target), up);
      projection.perspective(static_cast<float>(camera.fov),
                             float(size.width()) / std::max(1, size.height()),
                             static_cast<float>(camera.near.value_or(.05)),
                             static_cast<float>(camera.far.value_or(10000.0)));
      const auto vp = rhi()->clipSpaceCorrMatrix() * projection * view;
      QMatrix4x4 lightView, lightProjection;
      lightView.lookAt({20, 40, 25}, {0, 0, 0}, {0, 1, 0});
      lightProjection.ortho(-40, 40, -40, 40, .1F, 150.F);
      const auto light = rhi()->clipSpaceCorrMatrix() * lightProjection * lightView;
      std::array<float, 36> uniforms{};
      std::copy_n(vp.constData(), 16, uniforms.data());
      std::copy_n(light.constData(), 16, uniforms.data() + 16);
      uniforms[32] = rhi()->isClipDepthZeroToOne() ? 1.F : 0.F;
      update->updateDynamicBuffer(camera_.get(), 0, 144, uniforms.data());
      if (!data.empty()) {
        update->updateDynamicBuffer(mesh_.get(), 0, int(data.size() * sizeof(Vertex)), data.data());
      }
      if (hudSize_ != size) {
        hudPipeline_.reset();
        hudBindings_.reset();
        hud_.reset(rhi()->newTexture(QRhiTexture::RGBA8, size));
        if (!hud_->create()) {
          throw Error("render", "HUD texture creation failed");
        }

        hudBindings_.reset(rhi()->newShaderResourceBindings());
        hudBindings_->setBindings({QRhiShaderResourceBinding::sampledTexture(
            1, QRhiShaderResourceBinding::FragmentStage, hud_.get(), sampler_.get())});
        if (!hudBindings_->create()) {
          throw Error("render", "HUD binding creation failed");
        }
        hudPipeline_.reset(rhi()->newGraphicsPipeline());
        hudPipeline_->setTopology(QRhiGraphicsPipeline::TriangleStrip);
        hudPipeline_->setSampleCount(renderTarget()->sampleCount());
        hudPipeline_->setShaderStages(
            {{QRhiShaderStage::Vertex, shader(":/game/shaders/hud.vert.qsb")},
             {QRhiShaderStage::Fragment, shader(":/game/shaders/hud.frag.qsb")}});
        QRhiVertexInputLayout l;
        l.setBindings({{4 * sizeof(float)}});
        l.setAttributes({{0, 0, QRhiVertexInputAttribute::Float2, 0},
                         {0, 1, QRhiVertexInputAttribute::Float2, 2 * sizeof(float)}});
        hudPipeline_->setVertexInputLayout(l);
        hudPipeline_->setShaderResourceBindings(hudBindings_.get());
        hudPipeline_->setRenderPassDescriptor(renderTarget()->renderPassDescriptor());
        QRhiGraphicsPipeline::TargetBlend blend;
        blend.enable = true;
        blend.srcColor = QRhiGraphicsPipeline::One;
        blend.dstColor = QRhiGraphicsPipeline::OneMinusSrcAlpha;
        blend.srcAlpha = QRhiGraphicsPipeline::One;
        blend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
        hudPipeline_->setTargetBlends({blend});
        if (!hudPipeline_->create()) {
          throw Error("render", "HUD pipeline creation failed");
        }
        hudSize_ = size;
      }
      // Texture UV orientation is independent of the backend's clip-space Y.
      const bool flip = rhi()->isYUpInNDC();
      const float top = flip ? 1.F : -1.F, bottom = -top;
      const float quad[] = {-1, top, 0, 0, 1, top, 1, 0, -1, bottom, 0, 1, 1, bottom, 1, 1};
      update->uploadStaticBuffer(quad_.get(), quad);
      static const schema::NativeFrame emptyHudFrame{emptyFrame3d};
      update->uploadTexture(hud_.get(),
                            paintHudTyped(document_, framePtr_ ? *framePtr_ : emptyHudFrame, size));
      cb->beginPass(shadowTarget_.get(), Qt::transparent, {1, 0}, update.take());
      cb->setViewport({0, 0, 1024, 1024});
      if (!data.empty()) {
        cb->setGraphicsPipeline(shadowPipeline_.get());
        cb->setViewport({0, 0, 1024, 1024});
        cb->setShaderResources(shadowBindings_.get());
        const QRhiCommandBuffer::VertexInput input(mesh_.get(), 0);
        cb->setVertexInput(0, 1, &input);
        cb->draw(int(data.size()));
      }
      cb->endPass();
      if (editorOverlay_.mask != OverlayNone) {
        ViewportBatchGuard overlayUpdate(rhi()->nextResourceUpdateBatch());
        const bool drawOverlay = editorOverlayPass3d_.prepare(
            rhi(), renderTarget(), overlayUpdate.get(), vp, vector3(camera.position), doc3d, f3d,
            editorOverlay_, true);
        cb->beginPass(renderTarget(), QColor(18, 22, 30), {1, 0},
                      drawOverlay ? overlayUpdate.take() : nullptr);
        cb->setViewport({0, 0, float(size.width()), float(size.height())});
        if (!data.empty()) {
          cb->setGraphicsPipeline(meshPipeline_.get());
          cb->setViewport({0, 0, float(size.width()), float(size.height())});
          cb->setShaderResources(meshBindings_.get());
          const QRhiCommandBuffer::VertexInput input(mesh_.get(), 0);
          cb->setVertexInput(0, 1, &input);
          for (const auto &batch : draw.draws) {
            cb->setShaderResources(batch.texture.empty()
                                       ? meshBindings_.get()
                                       : surfaces_.at(batch.texture).bindings.get());
            cb->draw(batch.count, 1, batch.offset);
          }
        }
        if (drawOverlay) {
          editorOverlayPass3d_.recordDraw(cb, size);
        }
      } else {
        cb->beginPass(renderTarget(), QColor(18, 22, 30), {1, 0});
        cb->setViewport({0, 0, float(size.width()), float(size.height())});
        if (!data.empty()) {
          cb->setGraphicsPipeline(meshPipeline_.get());
          cb->setViewport({0, 0, float(size.width()), float(size.height())});
          cb->setShaderResources(meshBindings_.get());
          const QRhiCommandBuffer::VertexInput input(mesh_.get(), 0);
          cb->setVertexInput(0, 1, &input);
          for (const auto &batch : draw.draws) {
            cb->setShaderResources(batch.texture.empty()
                                       ? meshBindings_.get()
                                       : surfaces_.at(batch.texture).bindings.get());
            cb->draw(batch.count, 1, batch.offset);
          }
        }
      }
      cb->setGraphicsPipeline(hudPipeline_.get());
      cb->setViewport({0, 0, float(size.width()), float(size.height())});
      cb->setShaderResources(hudBindings_.get());
      const QRhiCommandBuffer::VertexInput input(quad_.get(), 0);
      cb->setVertexInput(0, 1, &input);
      cb->draw(4);
      cb->endPass();
      processPendingPicks3D(cb, size, doc3d, f3d);
      RenderReport next;
      next.backend = backendName_;
      next.dimension = "3d";
      next.tick = static_cast<std::uint64_t>(std::max<int64_t>(0, f3d.tick));
      next.drawCalls = draw.draws.size() + 1;
      next.entitiesRendered = f3d.entities.size();
      next.device = deviceName_;
      next.vertices = data.size();
      next.width = size.width();
      next.height = size.height();
      next.shadowMapSize = 1024;
      next.camera = camera;
      attachTimingExtras(next);
      report_ = std::move(next);
      error_.clear();
      transientRetryCount_ = 0;
      transientRetryPending_ = false;
    } catch (const Error &error) {
      drainPendingPicksAsEmpty();
      error_ = QString::fromUtf8(error.what());
      if (error.code == "render" && transientRetryCount_ < kMaxTransientRenderRetries) {
        ++transientRetryCount_;
        transientRetryPending_ = true;
      } else {
        transientRetryPending_ = false;
      }
    } catch (const std::exception &error) {
      drainPendingPicksAsEmpty();
      error_ = QString::fromUtf8(error.what());
      transientRetryPending_ = false;
    }
  }
};

GameViewport::GameViewport(QQuickItem *parent)
    : QQuickRhiItem(parent), pickBridge_(std::make_shared<PickBridge>()) {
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
void GameViewport::requestPick(float x, float y) {
  if (!pickBridge_) {
    return;
  }
  if (!std::isfinite(x) || !std::isfinite(y)) {
    GameViewportRenderer::deliverPickResult(pickBridge_, std::nullopt);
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
                                                    static_cast<float>(height()), 0, false,
                                                    presentationResetRevision_, documentRevision_});
  }
  if (evicted.has_value()) {
    GameViewportRenderer::deliverPickResult(pickBridge_, std::nullopt, evicted->requestId,
                                            evicted->tagged);
  }
  update();
}
void GameViewport::requestPickTagged(float x, float y, quint64 requestId) {
  if (!pickBridge_) {
    return;
  }
  if (!std::isfinite(x) || !std::isfinite(y)) {
    GameViewportRenderer::deliverPickResult(pickBridge_, std::nullopt, requestId, true);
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
                                                    static_cast<float>(height()), requestId, true,
                                                    presentationResetRevision_, documentRevision_});
  }
  if (evicted.has_value()) {
    GameViewportRenderer::deliverPickResult(pickBridge_, std::nullopt, evicted->requestId,
                                            evicted->tagged);
  }
  update();
}

namespace {

float distancePointToSegment2D(QPointF p, QPointF a, QPointF b) {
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
resolveEntityWorldTransform2D(const schema::NativeFrame2D &frame, const std::string &entityId) {
  if (!frame.omittedFields_.test(14) && !frame.worldTransforms.empty()) {
    if (const auto found = frame.worldTransforms.find(entityId);
        found != frame.worldTransforms.end()) {
      return found->second;
    }
  }
  std::map<std::string, const schema::NativeFrameEntity2D *> defs;
  for (const auto &entity : frame.entities) {
    defs.emplace(entity.id, &entity);
  }
  if (!defs.contains(entityId)) {
    return std::nullopt;
  }
  std::vector<std::string> chain;
  std::string current = entityId;
  while (!current.empty()) {
    if (chain.size() > defs.size()) {
      return std::nullopt;
    }
    const auto it = defs.find(current);
    if (it == defs.end()) {
      return std::nullopt;
    }
    chain.push_back(current);
    current = it->second->parentId.value_or(std::string{});
  }
  schema::NativeGame2dTransform world;
  bool hasParent = false;
  for (auto it = chain.rbegin(); it != chain.rend(); ++it) {
    const auto &local = defs.at(*it)->transform;
    if (!hasParent) {
      world = local;
      hasParent = true;
    } else {
      const double angle = world.rotation;
      const double lx = local.x * world.scaleX;
      const double ly = local.y * world.scaleY;
      world.x += std::cos(angle) * lx - std::sin(angle) * ly;
      world.y += std::sin(angle) * lx + std::cos(angle) * ly;
      world.rotation += local.rotation;
      world.scaleX *= local.scaleX;
      world.scaleY *= local.scaleY;
    }
  }
  return world;
}

} // namespace

void GameViewport::setEditorOverlay(const EditorOverlayState &state) {
  if (editorOverlay_ == state) {
    return;
  }
  editorOverlay_ = state;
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
  lookDragging_ = false;
  update();
}

int GameViewport::hitTestGizmoAxis(float x, float y) const {
  constexpr float kHitThresholdPx = 12.0F;
  if (!std::isfinite(x) || !std::isfinite(y) || width() <= 0.0 || height() <= 0.0) {
    return 0;
  }
  if ((editorOverlay_.mask & OverlayGizmo) == 0U || editorOverlay_.selectedEntityId.empty()) {
    return 0;
  }
  const auto framePtr = mailbox_ ? mailbox_->latestTyped(presentationMatchEpoch_) : nullptr;
  if (!framePtr) {
    return 0;
  }
  const QPointF cursor(x, y);
  const float w = static_cast<float>(width());
  const float h = static_cast<float>(height());

  if (const auto *doc3d = std::get_if<schema::NativeGame3dDocument>(&typedDocument_)) {
    const auto *f3d = std::get_if<schema::NativeFrame3D>(framePtr.get());
    if (!f3d) {
      return 0;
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

    const auto basis = EditorOverlayPass3D::computeGizmoBasis(*f3d, editorOverlay_, eye);
    if (!basis.has_value()) {
      return 0;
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

    int bestAxis = 0;
    float bestDist = kHitThresholdPx;
    if (editorOverlay_.transformTool == "rotate") {
      constexpr int kSegments = 24;
      const float radius = basis->scale * 0.85F;
      const float step = 2.0F * std::numbers::pi_v<float> / float(kSegments);
      const std::array<std::pair<QVector3D, QVector3D>, 3> planes = {{
          {basis->axisY, basis->axisZ},
          {basis->axisX, basis->axisZ},
          {basis->axisX, basis->axisY},
      }};
      for (int axis = 0; axis < 3; ++axis) {
        const auto &[u, v] = planes[static_cast<std::size_t>(axis)];
        auto prevScreen = project3D(basis->origin + u * radius);
        for (int s = 1; s <= kSegments; ++s) {
          const float ang = step * float(s);
          const QVector3D pt = basis->origin + (u * std::cos(ang) + v * std::sin(ang)) * radius;
          const auto currScreen = project3D(pt);
          if (prevScreen.has_value() && currScreen.has_value()) {
            const float d = distancePointToSegment2D(cursor, *prevScreen, *currScreen);
            if (d <= bestDist) {
              bestDist = d;
              bestAxis = axis + 1;
            }
          }
          prevScreen = currScreen;
        }
      }
      return bestAxis;
    }

    const auto originScreen = project3D(basis->origin);
    if (!originScreen.has_value()) {
      return 0;
    }
    constexpr float kOriginDeadZonePx = 10.0F;
    if (std::hypot(cursor.x() - originScreen->x(), cursor.y() - originScreen->y()) <
        kOriginDeadZonePx) {
      return 0;
    }
    const std::array<QVector3D, 3> axes = {basis->axisX, basis->axisY, basis->axisZ};
    for (int axis = 0; axis < 3; ++axis) {
      const auto tipScreen =
          project3D(basis->origin + axes[static_cast<std::size_t>(axis)] * basis->scale);
      if (!tipScreen.has_value()) {
        continue;
      }
      const float d = distancePointToSegment2D(cursor, *originScreen, *tipScreen);
      if (d <= bestDist) {
        bestDist = d;
        bestAxis = axis + 1;
      }
    }
    return bestAxis;
  }

  if (const auto *doc2d = std::get_if<schema::NativeGame2dDocument>(&typedDocument_)) {
    const auto *f2d = std::get_if<schema::NativeFrame2D>(framePtr.get());
    if (!f2d) {
      return 0;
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
      return 0;
    }
    const auto &t = *transformOpt;
    const auto worldToScreen = [&](double wx, double wy) -> QPointF {
      const double nx = (wx - cx) * 2.0 / worldW;
      const double ny = (wy - cy) * 2.0 / worldH;
      return QPointF((nx * 0.5 + 0.5) * double(w), (0.5 - ny * 0.5) * double(h));
    };
    const double pixelWorld =
        std::max(worldW / std::max(1.0, double(w)), worldH / std::max(1.0, double(h)));
    const double armLen = std::max(pixelWorld * 56.0, std::min(worldW, worldH) * 0.12);
    const double basisAngle = (editorOverlay_.coordinateSpace == "local") ? t.rotation : 0.0;

    if (editorOverlay_.transformTool == "rotate") {
      constexpr int kSegments = 24;
      const double radius = armLen * 0.85;
      const double step = 2.0 * std::numbers::pi / double(kSegments);
      QPointF prev = worldToScreen(t.x + radius, t.y);
      for (int s = 1; s <= kSegments; ++s) {
        const double ang = step * double(s);
        const QPointF curr =
            worldToScreen(t.x + std::cos(ang) * radius, t.y + std::sin(ang) * radius);
        if (distancePointToSegment2D(cursor, prev, curr) <= kHitThresholdPx) {
          return 3;
        }
        prev = curr;
      }
      return 0;
    }

    const QPointF originScreen = worldToScreen(t.x, t.y);
    constexpr float kOriginDeadZonePx = 10.0F;
    if (std::hypot(cursor.x() - originScreen.x(), cursor.y() - originScreen.y()) <
        kOriginDeadZonePx) {
      return 0;
    }
    const QPointF tipX =
        worldToScreen(t.x + std::cos(basisAngle) * armLen, t.y + std::sin(basisAngle) * armLen);
    const QPointF tipY =
        worldToScreen(t.x - std::sin(basisAngle) * armLen, t.y + std::cos(basisAngle) * armLen);
    const float distX = distancePointToSegment2D(cursor, originScreen, tipX);
    const float distY = distancePointToSegment2D(cursor, originScreen, tipY);
    if (distX <= kHitThresholdPx && distX <= distY) {
      return 1;
    }
    if (distY <= kHitThresholdPx) {
      return 2;
    }
  }
  return 0;
}

QVector3D GameViewport::cameraRightAxis() const {
  return computeCameraBasis3D(typedDocument_,
                              mailbox_ ? mailbox_->latestTyped(presentationMatchEpoch_) : nullptr)
      .right;
}

QVector3D GameViewport::cameraUpAxis() const {
  return computeCameraBasis3D(typedDocument_,
                              mailbox_ ? mailbox_->latestTyped(presentationMatchEpoch_) : nullptr)
      .up;
}

QVector3D GameViewport::cameraForwardAxis() const {
  return computeCameraBasis3D(typedDocument_,
                              mailbox_ ? mailbox_->latestTyped(presentationMatchEpoch_) : nullptr)
      .forward;
}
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
  return acceptsInput() && acceptsCameraLookTyped(typedDocument_);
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
  typedDocument_ = std::move(document);
  ++documentContentRevision_;
  if (resetPresentation) {
    ++documentRevision_;
  }
  if (!cameraLookInput()) {
    releaseLook();
  }
  update();
}
void GameViewport::setMailbox(std::shared_ptr<FrameMailbox> mailbox) {
  if (mailbox_ != mailbox) {
    mailbox_ = std::move(mailbox);
    presentationMatchEpoch_ = 0;
    ++mailboxRevision_;
  }
  update();
}
std::optional<schema::NativeFrame> GameViewport::frameTyped() const {
  const auto value = mailbox_ ? mailbox_->latestTyped(presentationMatchEpoch_) : nullptr;
  if (!value) {
    return std::nullopt;
  }
  return *value;
}
QQuickRhiItemRenderer *GameViewport::createRenderer() { return new GameViewportRenderer; }
std::optional<std::string> GameViewport::actionAt(QPointF position) const {
  const auto *widgets = hudWidgets(typedDocument_);
  if (!widgets) {
    return std::nullopt;
  }
  for (const auto &widget : *widgets) {
    if (const auto *button = std::get_if<schema::NativeGameHudWidgetButton>(&widget)) {
      if (bounds(button->bounds, size()).contains(position)) {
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
