#include "Scene2D.h"
#include "ResourceUpdateBatchGuard.h"
#include "document/Document.h"
#include <QBuffer>
#include <QColor>
#include <QFile>
#include <QFont>
#include <QImageReader>
#include <QMatrix4x4>
#include <QPainter>
#include <QRectF>
#include <QVector>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <functional>
#include <numbers>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

static void initializeScene2DShaders() {
  static const bool initialized = [] {
    Q_INIT_RESOURCE(game_shaders);
    return true;
  }();
  (void)initialized;
}

namespace nodetool::game {
namespace {
constexpr int MaxVertices2D = 1'000'000;
constexpr std::size_t MaxQuads2D = MaxVertices2D / 6;
constexpr std::size_t InitialQuadCapacity2D = 1024;
constexpr std::size_t MaxPointLights2D = 32;
constexpr int OverlayCircleSegments = 24;

// Static immutable unit quad: corners in [-1, 1]^2 matching TL, BL, BR, TR.
constexpr std::array<float, 8> kUnitQuadVertices = {
    -1.0F, 1.0F, -1.0F, -1.0F, 1.0F, -1.0F, 1.0F, 1.0F};
constexpr std::array<std::uint32_t, 6> kUnitQuadIndices = {0, 1, 2, 0, 2, 3};

// Compact per-instance quad payload (84 bytes/quad vs 176 bytes/quad for 4 expanded vertices).
struct SpriteInstance {
  float clipCx, clipCy, worldCx, worldCy;
  float clipHxX, clipHxY, worldHxX, worldHxY;
  float clipHyX, clipHyY, worldHyX, worldHyY;
  float uStart, vStart, uSpan, vSpan;
  float r, g, b, a;
  float unlit;
};
static_assert(sizeof(SpriteInstance) == 21 * sizeof(float));

// Non-owning transparent hash for zero-allocation string_view lookups into string-keyed maps.
struct StringViewHash {
  using is_transparent = void;
  [[nodiscard]] std::size_t operator()(std::string_view sv) const noexcept {
    return std::hash<std::string_view>{}(sv);
  }
  [[nodiscard]] std::size_t operator()(const std::string &s) const noexcept {
    return std::hash<std::string_view>{}(s);
  }
};

struct ColorRgba {
  float r = 1.0F;
  float g = 1.0F;
  float b = 1.0F;
  float a = 1.0F;
};

struct ResolvedAssetMeta {
  bool linearSampling = false;
  double pivotX = 0.5;
  double pivotY = 0.5;
  bool hasTrimSourceWidth = false;
  bool hasTrimSourceHeight = false;
  double trimSourceWidth = 0.0;
  double trimSourceHeight = 0.0;
  double trimX = 0.0;
  double trimY = 0.0;
};

struct ResolvedHudWidget {
  bool isButton = false;
  std::array<double, 4> bounds{};
  QString text;

  bool operator==(const ResolvedHudWidget &) const = default;
};

struct SourceGroup {
  enum class Kind : std::uint8_t { Sprite, Tilemap, Background };
  std::int64_t layer = 0;
  bool isBackground = false;
  std::size_t order = 0;
  std::size_t index = 0; // entity index for Sprite/Tilemap, background index for Background
  Kind kind = Kind::Sprite;
};

// Precomputed 24-segment unit circle sample directions (read-only).
const std::array<std::pair<double, double>, OverlayCircleSegments + 1> &overlayCircleUnitPts() {
  static const auto kPts = [] {
    std::array<std::pair<double, double>, OverlayCircleSegments + 1> pts{};
    const double step = 2.0 * std::numbers::pi / double(OverlayCircleSegments);
    for (int i = 0; i <= OverlayCircleSegments; ++i) {
      const double ang = step * double(i);
      pts[static_cast<std::size_t>(i)] = {std::cos(ang), std::sin(ang)};
    }
    return pts;
  }();
  return kPts;
}

void decodePreparedImage(PreparedAssets &assets, const std::string &id,
                         const std::optional<schema::NativeGame2dAssetTrim> &trim,
                         RenderImages &result, std::size_t &total) {
  const auto bytes = assets.bytes(id);
  // Non-owning view over `bytes` (kept alive on stack for the duration of synchronous decode).
  QByteArray encoded = QByteArray::fromRawData(reinterpret_cast<const char *>(bytes->data()),
                                               static_cast<qsizetype>(bytes->size()));
  QBuffer buffer(&encoded);
  buffer.open(QIODevice::ReadOnly);
  QImageReader reader(&buffer);
  const auto format = reader.format();
  if (format != "png" && format != "jpeg" && format != "jpg") {
    throw Error("asset", "Native 2D images must be PNG or JPEG: " + id);
  }
  const auto size = reader.size();
  const auto pixels = qint64(size.width()) * size.height();
  if (!size.isValid() || pixels > 16'777'216 || size.width() > 8192 || size.height() > 8192 ||
      total + std::size_t(pixels) > 64 * 1024 * 1024 || result.size() >= 256) {
    throw Error("resource_limit", "2D image decode budget exceeded: " + id);
  }
  if (trim.has_value()) {
    if (double(trim->x) + size.width() > double(trim->sourceWidth) ||
        double(trim->y) + size.height() > double(trim->sourceHeight)) {
      throw Error("asset", "Trim rectangle exceeds source canvas: " + id);
    }
  }
  auto image = reader.read();
  if (image.isNull() || image.size() != size) {
    throw Error("asset", "Cannot decode raster image: " + id);
  }
  total += std::size_t(pixels);
  result.emplace(id, image.convertToFormat(QImage::Format_RGBA8888_Premultiplied));
}

QShader loadShader(const char *path) {
  initializeScene2DShaders();
  QFile file(QString::fromUtf8(path));
  if (!file.open(QIODevice::ReadOnly)) {
    throw Error("render", std::string("2D shader unavailable: ") + path);
  }
  auto result = QShader::fromSerialized(file.readAll());
  if (!result.isValid()) {
    throw Error("render", std::string("Invalid 2D shader: ") + path);
  }
  return result;
}

ColorRgba parseColorRgba(std::string_view value) {
  if (value.empty() || value == "white" || value == "#ffffff" || value == "#FFFFFF") {
    return {1.0F, 1.0F, 1.0F, 1.0F};
  }
  const QColor parsed(QString::fromUtf8(value.data(), static_cast<qsizetype>(value.size())));
  if (!parsed.isValid()) {
    return {1.0F, 1.0F, 1.0F, 1.0F};
  }
  return {static_cast<float>(parsed.redF()), static_cast<float>(parsed.greenF()),
          static_cast<float>(parsed.blueF()), static_cast<float>(parsed.alphaF())};
}

QString formatHudText(const std::string &raw, const schema::NativeFrame2D &frame) {
  QString text = QString::fromStdString(raw);
  if (raw.find('{') == std::string::npos) {
    return text;
  }
  if (raw.find("{tick}") != std::string::npos) {
    const auto tick = static_cast<qulonglong>(std::max<std::int64_t>(0, frame.tick));
    text.replace(QStringLiteral("{tick}"), QString::number(tick));
  }
  if (raw.find("{score}") != std::string::npos) {
    text.replace(QStringLiteral("{score}"), QString::number(frame.score));
  }
  if (raw.find("{health}") != std::string::npos) {
    text.replace(QStringLiteral("{health}"), QString::number(frame.health));
  }
  return text;
}

QImage paintHudResolved(std::span<const ResolvedHudWidget> widgets, QSize size) {
  QImage image(size, QImage::Format_RGBA8888_Premultiplied);
  image.fill(Qt::transparent);
  QPainter painter(&image);
  painter.setRenderHint(QPainter::Antialiasing);
  painter.setFont(QFont(QStringLiteral("Sans Serif"), 14));
  for (const auto &widget : widgets) {
    const QRectF rect(widget.bounds[0] * size.width(), widget.bounds[1] * size.height(),
                      widget.bounds[2] * size.width(), widget.bounds[3] * size.height());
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

schema::NativeGame2dTransform composeTransform2D(const schema::NativeGame2dTransform &parent,
                                                 const schema::NativeGame2dTransform &local) {
  schema::NativeGame2dTransform world = local;
  const double ca = std::cos(parent.rotation);
  const double sa = std::sin(parent.rotation);
  const double sx = local.x * parent.scaleX;
  const double sy = local.y * parent.scaleY;
  world.x = parent.x + ca * sx - sa * sy;
  world.y = parent.y + sa * sx + ca * sy;
  world.rotation = parent.rotation + local.rotation;
  world.scaleX = parent.scaleX * local.scaleX;
  world.scaleY = parent.scaleY * local.scaleY;
  return world;
}

std::pair<double, double> resolveLightWorldPos(const schema::NativeGame2dTransform &t,
                                               const schema::NativeGame2dEntityLight2d &light) {
  if (!light.offset.has_value() || (light.offset->x == 0.0 && light.offset->y == 0.0)) {
    return {t.x, t.y};
  }
  const double ox = light.offset->x * t.scaleX;
  const double oy = light.offset->y * t.scaleY;
  const double ca = std::cos(t.rotation);
  const double sa = std::sin(t.rotation);
  return {t.x + ca * ox - sa * oy, t.y + sa * ox + ca * oy};
}
} // namespace

RenderImages prepareImagesTyped(PreparedAssets &assets,
                                std::span<const schema::NativeGame2dAsset> manifest) {
  RenderImages result;
  std::size_t total = 0;
  for (const auto &asset : manifest) {
    if (asset.kind != schema::NativeGameAssetKind::Image) {
      continue;
    }
    decodePreparedImage(assets, asset.id, asset.trim, result, total);
  }
  return result;
}

RenderImages prepareImagesTyped(PreparedAssets &assets,
                                std::span<const schema::NativeGameAsset> manifest) {
  RenderImages result;
  std::size_t total = 0;
  for (const auto &asset : manifest) {
    if (asset.kind != schema::NativeGameAssetKind::Image) {
      continue;
    }
    decodePreparedImage(assets, asset.id, std::nullopt, result, total);
  }
  return result;
}

// Thread affinity: Qt RHI render thread only.
// Declaration order ensures QRhiGraphicsPipelines are destroyed before the
// layout-compatible SRB, samplers, textures, and buffers they reference.
struct Scene2D::State {
  struct Surface {
    std::unique_ptr<QRhiTexture> texture;
    // [0] = Nearest, [1] = Linear; created lazily on first use of each mode.
    std::array<std::unique_ptr<QRhiShaderResourceBindings>, 2> bindings;
  };

  struct Batch {
    std::uint32_t firstQuad = 0;
    std::uint32_t quadCount = 0;
    // Non-owning pointer into `surfaces`, `hudSurface`, or `layoutSrb`.
    // Always cleared before any referenced surface is erased or replaced.
    QRhiShaderResourceBindings *srb = nullptr;
    bool additive = false;
    // -1 for sprites/tilemaps/overlays, -2 for HUD, >= 0 for each authored background index.
    std::int64_t boundary = -1;
  };

  QRhi *rhi = nullptr;
  std::uint64_t deviceGeneration = 0;
  // Shared with GameViewport/editor so immutable decoded images are reused
  // across frames without duplicating raster buffers on the render thread.
  std::shared_ptr<const RenderImages> images;

  // Device-lifetime GPU resources (retained across resize, sample count, and image reloads).
  std::unique_ptr<QRhiBuffer> lights;
  std::unique_ptr<QRhiBuffer> unitQuadVertices;
  std::unique_ptr<QRhiBuffer> unitQuadIndices;
  bool unitQuadUploaded = false;
  std::array<std::unique_ptr<QRhiSampler>, 2> samplers;
  // Permanent 1x1 texture + SRB used both as the stable pipeline-layout
  // representative and (after lazy 1x1 white upload) as the editor overlay surface.
  std::unique_ptr<QRhiTexture> layoutTexture;
  std::unique_ptr<QRhiShaderResourceBindings> layoutSrb;
  bool whiteTextureUploaded = false;

  // Dynamic instanced quad buffer (grows geometrically up to MaxQuads2D).
  std::unique_ptr<QRhiBuffer> instances;
  std::size_t quadCapacity = 0;

  // Lazily resident per-asset textures/SRBs for the active RenderImages collection.
  std::unordered_map<std::string, Surface, StringViewHash, std::equal_to<>> surfaces;

  // Dedicated HUD surface with committed content cache key.
  Surface hudSurface;
  QSize committedHudSize;
  std::vector<ResolvedHudWidget> committedHudWidgets;
  bool hasCommittedHud = false;

  // Deserialized sprite shaders cached per device state.
  QShader vertShader;
  QShader fragShader;
  bool shadersLoaded = false;

  // Pipeline compatibility state (decoupled from texture/HUD/viewport size).
  int pipelineSamples = 0;
  QVector<quint32> pipelineRenderPassFormat;
  std::array<std::unique_ptr<QRhiGraphicsPipeline>, 2> pipelines;

  // Lighting UBO dirty tracking.
  std::array<float, 260> lastUploadedLighting{};
  bool hasUploadedLighting = false;

  // Reusable per-frame CPU scratch (retained capacity, zero steady-state allocations).
  std::vector<SpriteInstance> instanceStaging;
  std::vector<Batch> batches;
  std::vector<SourceGroup> sourceScratch;
  std::vector<std::size_t> entityOrderScratch;
  std::vector<schema::NativeGame2dTransform> worldTransformScratch;
  std::vector<std::uint8_t> resolvedTransformScratch;
  std::vector<std::size_t> parentChainScratch;
  std::vector<std::uint8_t> renderedEntityScratch;
  std::vector<ResolvedHudWidget> hudWidgetScratch;

  // Committed submission cache state for unchanged FrameMailbox snapshots (R4-10).
  bool hasCommittedSubmission = false;
  Scene2DSubmissionKey lastSubmissionKey;
  QSize lastSubmissionSize;
  EditorOverlayState lastSubmissionOverlay;
  QMatrix4x4 lastSubmissionClipCorr;
  std::uint64_t lastSubmissionResourceGen = 0;
  std::int64_t lastSubmissionTick = 0;
  double lastSubmissionScore = 0.0;
  double lastSubmissionHealth = 0.0;
  std::size_t lastSubmissionEntityCount = 0;
  std::string lastSubmissionSceneId;
  RenderReport lastCommittedReport;

  Scene2DStats stats;

  // Thread affinity: Qt RHI render thread only.
  // Scoped transactional owner of a QRhiResourceUpdateBatch for Scene2D.
  // Releases the unsubmitted batch back to QRhi BEFORE rolling back any newly
  // staged surfaces or cache markers if frame preparation throws before beginPass().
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
    [[nodiscard]] QRhiResourceUpdateBatch *takeBatch() noexcept {
      committed_ = true;
      return guard_.take();
    }

    void markImagesReloaded() noexcept { imagesReloaded_ = true; }
    void recordSurface(std::string id) { stagedSurfaces_.push_back(std::move(id)); }

  private:
    void rollback() noexcept {
      // Return the unsubmitted batch to QRhi before destroying any textures it references.
      guard_.reset();
      state_.hasCommittedSubmission = false;
      state_.batches.clear();
      if (imagesReloaded_) {
        state_.surfaces.clear();
        state_.images.reset();
        return;
      }
      for (const auto &id : stagedSurfaces_) {
        state_.surfaces.erase(id);
      }
    }

    State &state_;
    ResourceUpdateBatchGuard guard_;
    bool committed_ = false;
    bool imagesReloaded_ = false;
    std::vector<std::string> stagedSurfaces_;
  };
};

Scene2D::Scene2D() : state_(std::make_unique<State>()) {}
Scene2D::~Scene2D() = default;

void Scene2D::setEditorOverlay(EditorOverlayState state) { overlay_ = std::move(state); }

const EditorOverlayState &Scene2D::editorOverlay() const { return overlay_; }

Scene2DStats Scene2D::stats() const {
  const auto &s = *state_;
  Scene2DStats out = s.stats;
  out.instanceBytesPerQuad = sizeof(SpriteInstance);
  std::size_t texCount = s.surfaces.size();
  std::size_t srbCount = 0;
  for (const auto &[id, surf] : s.surfaces) {
    (void)id;
    if (surf.bindings[0]) {
      ++srbCount;
    }
    if (surf.bindings[1]) {
      ++srbCount;
    }
  }
  if (s.hudSurface.texture) {
    ++texCount;
    if (s.hudSurface.bindings[0]) {
      ++srbCount;
    }
    if (s.hudSurface.bindings[1]) {
      ++srbCount;
    }
  }
  out.residentTextures = texCount;
  out.residentSrbs = srbCount;
  return out;
}

RenderReport Scene2D::renderTyped(QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *target,
                                  const schema::NativeGame2dDocument &document,
                                  const schema::NativeFrame2D &frame,
                                  const std::shared_ptr<const RenderImages> &images) {
  return renderTypedImpl(rhi, cb, target, document, frame, images, nullptr);
}

RenderReport Scene2D::renderTyped(QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *target,
                                  const schema::NativeGame2dDocument &document,
                                  const schema::NativeFrame2D &frame,
                                  const std::shared_ptr<const RenderImages> &images,
                                  const Scene2DSubmissionKey &submissionKey) {
  return renderTypedImpl(rhi, cb, target, document, frame, images, &submissionKey);
}

RenderReport Scene2D::renderTypedImpl(QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *target,
                                      const schema::NativeGame2dDocument &document,
                                      const schema::NativeFrame2D &frame,
                                      const std::shared_ptr<const RenderImages> &images,
                                      const Scene2DSubmissionKey *submissionKey) {
  if (!rhi->isFeatureSupported(QRhi::Instancing)) {
    throw Error("render", "2D instanced rendering requires QRhi::Instancing");
  }

  // 1. Device-scoped initialization (only when QRhi device changes; NOT on resize/sample change).
  if (state_->rhi != rhi) {
    auto next = std::make_unique<State>();
    next->rhi = rhi;
    next->deviceGeneration = state_->deviceGeneration + 1;
    next->lights.reset(
        rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, 65 * 4 * sizeof(float)));
    next->unitQuadVertices.reset(rhi->newBuffer(
        QRhiBuffer::Immutable, QRhiBuffer::VertexBuffer,
        static_cast<quint32>(kUnitQuadVertices.size() * sizeof(float))));
    next->unitQuadIndices.reset(rhi->newBuffer(
        QRhiBuffer::Immutable, QRhiBuffer::IndexBuffer,
        static_cast<quint32>(kUnitQuadIndices.size() * sizeof(std::uint32_t))));
    if (!next->lights->create() || !next->unitQuadVertices->create() ||
        !next->unitQuadIndices->create()) {
      throw Error("render", "2D buffers unavailable");
    }
    for (int i = 0; i < 2; ++i) {
      next->samplers[i].reset(rhi->newSampler(i ? QRhiSampler::Linear : QRhiSampler::Nearest,
                                              i ? QRhiSampler::Linear : QRhiSampler::Nearest,
                                              QRhiSampler::None, QRhiSampler::ClampToEdge,
                                              QRhiSampler::ClampToEdge));
      if (!next->samplers[i]->create()) {
        throw Error("render", "2D sampler unavailable");
      }
    }
    next->layoutTexture.reset(rhi->newTexture(QRhiTexture::RGBA8, QSize(1, 1)));
    if (!next->layoutTexture->create()) {
      throw Error("render", "2D layout texture unavailable");
    }
    next->layoutSrb.reset(rhi->newShaderResourceBindings());
    next->layoutSrb->setBindings(
        {QRhiShaderResourceBinding::uniformBuffer(0, QRhiShaderResourceBinding::FragmentStage,
                                                  next->lights.get()),
         QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage,
                                                   next->layoutTexture.get(),
                                                   next->samplers[0].get())});
    if (!next->layoutSrb->create()) {
      throw Error("render", "2D layout binding unavailable");
    }
    state_ = std::move(next);
  }
  auto &n = *state_;

  // 2. Check pipeline compatibility independently of surface/HUD/viewport size (R4-15).
  auto *rpDesc = target->renderPassDescriptor();
  const auto rpFormat = rpDesc ? rpDesc->serializedFormat() : QVector<quint32>{};
  const int sampleCount = target->sampleCount();
  if (n.pipelineSamples != sampleCount || n.pipelineRenderPassFormat != rpFormat) {
    n.pipelines[0].reset();
    n.pipelines[1].reset();
    n.pipelineSamples = sampleCount;
    n.pipelineRenderPassFormat = rpFormat;
  }

  const auto ensurePipeline = [&](bool additive) {
    const std::size_t idx = additive ? 1U : 0U;
    if (n.pipelines[idx]) {
      return;
    }
    if (!n.shadersLoaded) {
      n.vertShader = loadShader(":/game/shaders/sprite.vert.qsb");
      n.fragShader = loadShader(":/game/shaders/sprite.frag.qsb");
      n.shadersLoaded = true;
    }
    std::unique_ptr<QRhiGraphicsPipeline> pipeline(rhi->newGraphicsPipeline());
    pipeline->setTopology(QRhiGraphicsPipeline::Triangles);
    pipeline->setSampleCount(sampleCount);
    pipeline->setShaderStages(
        {{QRhiShaderStage::Vertex, n.vertShader}, {QRhiShaderStage::Fragment, n.fragShader}});
    QRhiVertexInputLayout layout;
    layout.setBindings({
        {static_cast<quint32>(2 * sizeof(float)), QRhiVertexInputBinding::PerVertex},
        {static_cast<quint32>(sizeof(SpriteInstance)), QRhiVertexInputBinding::PerInstance},
    });
    layout.setAttributes({
        {0, 0, QRhiVertexInputAttribute::Float2, 0},
        {1, 1, QRhiVertexInputAttribute::Float4, 0},
        {1, 2, QRhiVertexInputAttribute::Float4, 4 * sizeof(float)},
        {1, 3, QRhiVertexInputAttribute::Float4, 8 * sizeof(float)},
        {1, 4, QRhiVertexInputAttribute::Float4, 12 * sizeof(float)},
        {1, 5, QRhiVertexInputAttribute::Float4, 16 * sizeof(float)},
        {1, 6, QRhiVertexInputAttribute::Float, 20 * sizeof(float)},
    });
    pipeline->setVertexInputLayout(layout);
    pipeline->setShaderResourceBindings(n.layoutSrb.get());
    pipeline->setRenderPassDescriptor(rpDesc);
    QRhiGraphicsPipeline::TargetBlend blend;
    blend.enable = true;
    blend.srcColor = QRhiGraphicsPipeline::One;
    blend.dstColor = additive ? QRhiGraphicsPipeline::One : QRhiGraphicsPipeline::OneMinusSrcAlpha;
    blend.srcAlpha = QRhiGraphicsPipeline::One;
    blend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
    pipeline->setTargetBlends({blend});
    if (!pipeline->create()) {
      throw Error("render", "2D pipeline unavailable");
    }
    n.pipelines[idx] = std::move(pipeline);
    ++n.stats.pipelineBuilds;
  };

  const auto recordDrawPass = [&](QRhiResourceUpdateBatch *uploadBatch, QSize viewportSize) {
    cb->beginPass(target, QColor(18, 22, 30), {1, 0}, uploadBatch);
    QRhiGraphicsPipeline *boundPipeline = nullptr;
    QRhiShaderResourceBindings *boundSrb = nullptr;
    for (const auto &batch : n.batches) {
      auto *pipeline = n.pipelines[batch.additive ? 1U : 0U].get();
      if (pipeline != boundPipeline) {
        cb->setGraphicsPipeline(pipeline);
        cb->setViewport({0, 0, float(viewportSize.width()), float(viewportSize.height())});
        boundPipeline = pipeline;
        boundSrb = nullptr;
      }
      if (batch.srb != boundSrb) {
        cb->setShaderResources(batch.srb);
        boundSrb = batch.srb;
      }
      const QRhiCommandBuffer::VertexInput vertexInputs[] = {
          {n.unitQuadVertices.get(), 0},
          {n.instances.get(), static_cast<quint32>(batch.firstQuad * sizeof(SpriteInstance))}};
      cb->setVertexInput(0, 2, vertexInputs, n.unitQuadIndices.get(), 0,
                         QRhiCommandBuffer::IndexUInt32);
      cb->drawIndexed(6U, batch.quadCount, 0U, 0, 0U);
    }
    cb->endPass();
  };

  const QSize size = target->pixelSize();
  const auto correction = rhi->clipSpaceCorrMatrix();
  const std::string &sceneId = (!frame.omittedFields_.test(2) && !frame.sceneId.empty())
                                   ? frame.sceneId
                                   : document.initialSceneId;

  // 3. Reuse committed 2D submission for unchanged immutable snapshots (R4-10).
  const bool hasValidSubmissionKey =
      submissionKey != nullptr && submissionKey->frameIdentity != nullptr &&
      submissionKey->frameGeneration != 0;
  if (hasValidSubmissionKey && n.hasCommittedSubmission && n.images == images &&
      n.lastSubmissionKey == *submissionKey && n.lastSubmissionSize == size &&
      n.lastSubmissionOverlay == overlay_ && n.lastSubmissionClipCorr == correction &&
      n.lastSubmissionResourceGen == n.deviceGeneration && n.lastSubmissionTick == frame.tick &&
      n.lastSubmissionScore == frame.score && n.lastSubmissionHealth == frame.health &&
      n.lastSubmissionEntityCount == frame.entities.size() &&
      n.lastSubmissionSceneId == sceneId) {
    bool needAlpha = false;
    bool needAdditive = false;
    for (const auto &batch : n.batches) {
      if (batch.additive) {
        needAdditive = true;
      } else {
        needAlpha = true;
      }
    }
    if (needAlpha) {
      ensurePipeline(false);
    }
    if (needAdditive) {
      ensurePipeline(true);
    }
    recordDrawPass(nullptr, size);
    ++n.stats.submissionCacheHits;
    n.stats.lastUploadedInstanceBytes = 0;
    return n.lastCommittedReport;
  }

  // Declare staged GPU objects BEFORE `tx` so stack unwinding on exception
  // releases the unsubmitted QRhiResourceUpdateBatch before destroying buffers/textures.
  std::unique_ptr<QRhiBuffer> pendingInstances;
  std::optional<State::Surface> pendingHudSurface;
  State::UploadTransaction tx(n, rhi->nextResourceUpdateBatch());

  // Any mutation invalidates the previous submission cache until this frame commits.
  n.hasCommittedSubmission = false;
  n.instanceStaging.clear();
  n.batches.clear();

  if (!n.unitQuadUploaded) {
    tx.batch()->uploadStaticBuffer(n.unitQuadVertices.get(), kUnitQuadVertices.data());
    tx.batch()->uploadStaticBuffer(n.unitQuadIndices.get(), kUnitQuadIndices.data());
  }

  // Track pending stat increments and apply them only when the upload batch commits.
  std::uint64_t frameTextureUploads = 0;
  std::uint64_t frameSrbCreates = 0;
  std::uint64_t frameHudUploads = 0;
  bool stageWhiteTextureUpload = false;

  // 4. Asset image replacement clears GPU surfaces WITHOUT eager upload or pipeline reset (R4-14, R4-15).
  if (n.images != images) {
    tx.markImagesReloaded();
    n.surfaces.clear();
    n.images = images;
  }

  const auto createSrbForTexture = [&](QRhiTexture *texture, bool linear) {
    std::unique_ptr<QRhiShaderResourceBindings> srb(rhi->newShaderResourceBindings());
    srb->setBindings(
        {QRhiShaderResourceBinding::uniformBuffer(0, QRhiShaderResourceBinding::FragmentStage,
                                                  n.lights.get()),
         QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage,
                                                   texture, n.samplers[linear ? 1U : 0U].get())});
    if (!srb->create()) {
      throw Error("render", "2D texture binding unavailable");
    }
    ++frameSrbCreates;
    return srb;
  };

  // Lazily uploads a prepared image and creates only the requested Nearest/Linear SRB (R4-14).
  const auto ensureSurfaceSrb = [&](const std::string &id, const QImage &image,
                                    bool linear) -> QRhiShaderResourceBindings * {
    const std::size_t modeIdx = linear ? 1U : 0U;
    auto it = n.surfaces.find(id);
    if (it == n.surfaces.end()) {
      State::Surface surface;
      surface.texture.reset(rhi->newTexture(QRhiTexture::RGBA8, image.size()));
      if (!surface.texture->create()) {
        throw Error("render", "2D texture unavailable");
      }
      surface.bindings[modeIdx] = createSrbForTexture(surface.texture.get(), linear);
      tx.recordSurface(id);
      tx.batch()->uploadTexture(surface.texture.get(), image);
      ++frameTextureUploads;
      auto [inserted, _] = n.surfaces.emplace(id, std::move(surface));
      return inserted->second.bindings[modeIdx].get();
    }
    if (!it->second.bindings[modeIdx]) {
      it->second.bindings[modeIdx] = createSrbForTexture(it->second.texture.get(), linear);
    }
    return it->second.bindings[modeIdx].get();
  };

  // 5. Resolve camera projection and clip-space affine coefficients once per frame (R4-7).
  double zoom = 1.0;
  double cx = 0.0;
  double cy = 0.0;
  double cameraWidth = 16.0;
  double cameraHeight = 9.0;
  if (document.camera2d.has_value()) {
    const auto &docCam = *document.camera2d;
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
      !frame.omittedFields_.test(16) &&
      ((!frame.camera.omittedFields_.test(1) && frame.camera.width > 0.0) ||
       (!frame.camera.omittedFields_.test(2) && frame.camera.height > 0.0) ||
       (!frame.camera.omittedFields_.test(3) && frame.camera.x != 0.0) ||
       (!frame.camera.omittedFields_.test(4) && frame.camera.y != 0.0) ||
       (!frame.camera.omittedFields_.test(0) && frame.camera.zoom > 0.0 &&
        frame.camera.zoom != 1.0));
  if (frameHasCamera) {
    const auto &cam = frame.camera;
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
  // Fit the authored camera without stretching its coordinate system.
  const double aspect = double(size.width()) / std::max(1, size.height());
  const double width = std::max(viewWidth, viewHeight * aspect);
  const double height = std::max(viewHeight, viewWidth / aspect);
  const double halfViewW = width * 0.5;
  const double halfViewH = height * 0.5;
  const double invHalfW = 2.0 / width;
  const double invHalfH = 2.0 / height;

  const float corrXX = correction(0, 0);
  const float corrXY = correction(0, 1);
  const float corrXT = correction(0, 3);
  const float corrYX = correction(1, 0);
  const float corrYY = correction(1, 1);
  const float corrYT = correction(1, 3);

  const auto appendBatch = [&](QRhiShaderResourceBindings *srb, bool additive,
                               std::int64_t boundary, std::uint32_t quadIndex) {
    if (!n.batches.empty()) {
      auto &prev = n.batches.back();
      if (prev.srb == srb && prev.additive == additive && prev.boundary == boundary &&
          prev.firstQuad + prev.quadCount == quadIndex) {
        ++prev.quadCount;
        return;
      }
    }
    n.batches.push_back({quadIndex, 1U, srb, additive, boundary});
  };

  const auto pushWorldInstance = [&](double x, double y, double hxX, double hxY, double hyX,
                                     double hyY, float uStart, float vStart, float uSpan,
                                     float vSpan, const ColorRgba &color, float unlit) {
    const auto ndcCx = static_cast<float>((x - cx) * invHalfW);
    const auto ndcCy = static_cast<float>((y - cy) * invHalfH);
    const auto ndcHxX = static_cast<float>(hxX * invHalfW);
    const auto ndcHxY = static_cast<float>(hxY * invHalfH);
    const auto ndcHyX = static_cast<float>(hyX * invHalfW);
    const auto ndcHyY = static_cast<float>(hyY * invHalfH);
    n.instanceStaging.push_back(SpriteInstance{
        corrXX * ndcCx + corrXY * ndcCy + corrXT,
        corrYX * ndcCx + corrYY * ndcCy + corrYT,
        static_cast<float>(x),
        static_cast<float>(y),
        corrXX * ndcHxX + corrXY * ndcHxY,
        corrYX * ndcHxX + corrYY * ndcHxY,
        static_cast<float>(hxX),
        static_cast<float>(hxY),
        corrXX * ndcHyX + corrXY * ndcHyY,
        corrYX * ndcHyX + corrYY * ndcHyY,
        static_cast<float>(hyX),
        static_cast<float>(hyY),
        uStart,
        vStart,
        uSpan,
        vSpan,
        color.r,
        color.g,
        color.b,
        color.a,
        unlit,
    });
  };

  // 6. Build combined single-pass asset metadata lookup (R4-6).
  std::unordered_map<std::string_view, ResolvedAssetMeta> assetMeta;
  assetMeta.reserve(document.assets.size());
  for (const auto &asset : document.assets) {
    ResolvedAssetMeta meta;
    meta.linearSampling =
        asset.sampling.has_value() && *asset.sampling == schema::NativeGame2dAssetSampling::Linear;
    if (asset.pivot.has_value()) {
      if (!asset.pivot->omittedFields_.test(0)) {
        meta.pivotX = asset.pivot->x;
      }
      if (!asset.pivot->omittedFields_.test(1)) {
        meta.pivotY = asset.pivot->y;
      }
    }
    if (asset.trim.has_value()) {
      meta.hasTrimSourceWidth = !asset.trim->omittedFields_.test(0);
      meta.hasTrimSourceHeight = !asset.trim->omittedFields_.test(1);
      if (meta.hasTrimSourceWidth) {
        meta.trimSourceWidth = double(asset.trim->sourceWidth);
      }
      if (meta.hasTrimSourceHeight) {
        meta.trimSourceHeight = double(asset.trim->sourceHeight);
      }
      if (!asset.trim->omittedFields_.test(2)) {
        meta.trimX = double(asset.trim->x);
      }
      if (!asset.trim->omittedFields_.test(3)) {
        meta.trimY = double(asset.trim->y);
      }
    }
    assetMeta.insert_or_assign(std::string_view(asset.id), meta);
  }

  const schema::NativeGame2dScene *activeScene = nullptr;
  for (const auto &scene : document.scenes) {
    if (scene.id == sceneId) {
      activeScene = &scene;
      break;
    }
  }

  // 7. Resolve dense authored order directly into reusable scratch (R4-8).
  const std::size_t entityCount = frame.entities.size();
  n.entityOrderScratch.resize(entityCount);
  std::size_t nextFallbackOrder = 128;
  if (!frame.authoredOrder.empty()) {
    for (const auto &[id, ord] : frame.authoredOrder) {
      (void)id;
      if (ord >= 0) {
        nextFallbackOrder = std::max(nextFallbackOrder, static_cast<std::size_t>(ord) + 1);
      }
    }
    for (std::size_t i = 0; i < entityCount; ++i) {
      const auto it = frame.authoredOrder.find(frame.entities[i].id);
      if (it != frame.authoredOrder.end() && it->second >= 0) {
        n.entityOrderScratch[i] = static_cast<std::size_t>(it->second);
      } else {
        n.entityOrderScratch[i] = nextFallbackOrder++;
      }
    }
  } else if (activeScene != nullptr) {
    const bool hasPrefabs = std::any_of(
        activeScene->entities.begin(), activeScene->entities.end(),
        [](const schema::NativeGame2dEntity &entity) { return entity.prefabId.has_value(); });
    std::unordered_map<std::string_view, std::size_t> sceneOrder;
    decltype(resolvePrefabsTyped(schema::NativeGameDocument{document}, sceneId)) resolvedPrefabs;
    if (hasPrefabs) {
      resolvedPrefabs = resolvePrefabsTyped(schema::NativeGameDocument{document}, sceneId);
      sceneOrder.reserve(resolvedPrefabs.size());
      for (const auto &resolved : resolvedPrefabs) {
        if (const auto *e2d = std::get_if<RuntimeEntity2D>(&resolved)) {
          sceneOrder.emplace(std::string_view(e2d->authored.id), nextFallbackOrder++);
        }
      }
    } else {
      sceneOrder.reserve(activeScene->entities.size());
      for (const auto &entity : activeScene->entities) {
        sceneOrder.emplace(std::string_view(entity.id), nextFallbackOrder++);
      }
    }
    for (std::size_t i = 0; i < entityCount; ++i) {
      const auto it = sceneOrder.find(std::string_view(frame.entities[i].id));
      n.entityOrderScratch[i] = (it != sceneOrder.end()) ? it->second : nextFallbackOrder++;
    }
  } else if (!document.scenes.empty() || !sceneId.empty()) {
    throw Error("validation_error", "Scene does not exist: " + sceneId);
  } else {
    for (std::size_t i = 0; i < entityCount; ++i) {
      n.entityOrderScratch[i] = nextFallbackOrder++;
    }
  }

  // 8. Resolve dense world transforms with zero per-entity map/vector allocations (R4-8).
  n.worldTransformScratch.resize(entityCount);
  const bool hasFrameWorldTransforms =
      !frame.omittedFields_.test(14) && !frame.worldTransforms.empty();
  if (hasFrameWorldTransforms) {
    for (std::size_t i = 0; i < entityCount; ++i) {
      n.worldTransformScratch[i] = frame.worldTransforms.at(frame.entities[i].id);
    }
  } else {
    bool anyParent = false;
    for (std::size_t i = 0; i < entityCount; ++i) {
      if (frame.entities[i].parentId.has_value() && !frame.entities[i].parentId->empty()) {
        anyParent = true;
        break;
      }
    }
    if (!anyParent) {
      for (std::size_t i = 0; i < entityCount; ++i) {
        n.worldTransformScratch[i] = frame.entities[i].transform;
      }
    } else {
      std::unordered_map<std::string_view, std::size_t> idToIndex;
      idToIndex.reserve(entityCount);
      for (std::size_t i = 0; i < entityCount; ++i) {
        idToIndex.emplace(std::string_view(frame.entities[i].id), i);
      }
      n.resolvedTransformScratch.assign(entityCount, 0U);
      for (std::size_t i = 0; i < entityCount; ++i) {
        if (n.resolvedTransformScratch[i] == 2U) {
          continue;
        }
        n.parentChainScratch.clear();
        std::size_t cur = i;
        while (true) {
          if (n.resolvedTransformScratch[cur] == 2U) {
            break;
          }
          if (n.resolvedTransformScratch[cur] == 1U) {
            throw Error("render", "2D parent cycle");
          }
          n.resolvedTransformScratch[cur] = 1U;
          n.parentChainScratch.push_back(cur);
          const auto &parentId = frame.entities[cur].parentId;
          if (!parentId.has_value() || parentId->empty()) {
            break;
          }
          const auto found = idToIndex.find(std::string_view(*parentId));
          if (found == idToIndex.end()) {
            throw Error("render", "2D parent missing");
          }
          cur = found->second;
        }
        while (!n.parentChainScratch.empty()) {
          const std::size_t idx = n.parentChainScratch.back();
          n.parentChainScratch.pop_back();
          const auto &def = frame.entities[idx];
          if (def.parentId.has_value() && !def.parentId->empty()) {
            const std::size_t parentIdx = idToIndex.at(std::string_view(*def.parentId));
            n.worldTransformScratch[idx] =
                composeTransform2D(n.worldTransformScratch[parentIdx], def.transform);
          } else {
            n.worldTransformScratch[idx] = def.transform;
          }
          n.resolvedTransformScratch[idx] = 2U;
        }
      }
    }
  }

  // 9. Collect lightweight source groups and sort BEFORE expanding quads (R4-5).
  const std::uint64_t frameTick = frame.tick > 0 ? static_cast<std::uint64_t>(frame.tick) : 0ULL;
  const auto &backgrounds = (activeScene != nullptr && activeScene->backgrounds.has_value())
                                ? *activeScene->backgrounds
                                : document.backgrounds;

  n.sourceScratch.clear();
  for (std::size_t i = 0; i < entityCount; ++i) {
    const auto &entity = frame.entities[i];
    const std::size_t entityOrder = n.entityOrderScratch[i];
    if (entity.sprite.has_value()) {
      n.sourceScratch.push_back(
          {entity.sprite->layer, false, entityOrder, i, SourceGroup::Kind::Sprite});
    }
    if (entity.tilemap.has_value() && !entity.tilemap->tiles.empty()) {
      n.sourceScratch.push_back(
          {entity.tilemap->layer, false, entityOrder, i, SourceGroup::Kind::Tilemap});
    }
  }
  for (std::size_t bgIdx = 0; bgIdx < backgrounds.size(); ++bgIdx) {
    n.sourceScratch.push_back(
        {backgrounds[bgIdx].layer, true, bgIdx, bgIdx, SourceGroup::Kind::Background});
  }

  std::stable_sort(n.sourceScratch.begin(), n.sourceScratch.end(),
                   [](const SourceGroup &a, const SourceGroup &b) {
                     if (a.layer != b.layer) {
                       return a.layer < b.layer;
                     }
                     if (a.isBackground != b.isBackground) {
                       return a.isBackground;
                     }
                     return a.order < b.order;
                   });

  // 10. Expand sorted source groups directly into compact instances and batches (R4-3..R4-7, R4-11, R4-14).
  n.renderedEntityScratch.assign(entityCount, 0U);
  std::size_t renderedEntityCount = 0;
  std::size_t candidateItems = 0;

  const auto markEntityRendered = [&](std::size_t entityIdx) {
    if (n.renderedEntityScratch[entityIdx] == 0U) {
      n.renderedEntityScratch[entityIdx] = 1U;
      ++renderedEntityCount;
    }
  };

  const auto accountCandidate = [&](std::size_t count) {
    if (count > MaxQuads2D - 1 || candidateItems > MaxQuads2D - 1 - count) {
      throw Error("resource_limit", "2D visible item budget exceeded");
    }
    candidateItems += count;
  };

  const auto requirePreparedImage = [&](const std::string &assetId) -> const QImage & {
    if (!images) {
      throw Error("asset", "2D image not prepared: " + assetId);
    }
    const auto it = images->find(assetId);
    if (it == images->end()) {
      throw Error("asset", "2D image not prepared: " + assetId);
    }
    return it->second;
  };

  const auto validateFrame = [](const std::string &assetId,
                                const std::optional<schema::NativeGame2dEntitySpriteFrame> &frameOpt,
                                QSize imageSize, double &fx, double &fy, double &fw, double &fh) {
    if (frameOpt.has_value()) {
      fx = double(frameOpt->x);
      fy = double(frameOpt->y);
      fw = double(frameOpt->width);
      fh = double(frameOpt->height);
    } else {
      fx = 0.0;
      fy = 0.0;
      fw = double(imageSize.width());
      fh = double(imageSize.height());
    }
    if (fx < 0.0 || fy < 0.0 || fw <= 0.0 || fh <= 0.0 || fx + fw > imageSize.width() ||
        fy + fh > imageSize.height()) {
      throw Error("asset", "Sprite atlas frame outside image: " + assetId);
    }
  };

  const double seconds = double(frameTick) / 60.0;

  for (const auto &source : n.sourceScratch) {
    if (source.kind == SourceGroup::Kind::Sprite) {
      const auto &entity = frame.entities[source.index];
      const auto &sprite = *entity.sprite;
      const auto &t = n.worldTransformScratch[source.index];

      accountCandidate(1U);

      auto spriteFrame = sprite.frame;
      if (!spriteFrame.has_value() && entity.animator.has_value() &&
          !entity.animator->frames.empty()) {
        const auto &animator = *entity.animator;
        const std::uint64_t ticksPerFrame =
            (!animator.omittedFields_.test(1) && animator.ticksPerFrame > 0)
                ? static_cast<std::uint64_t>(animator.ticksPerFrame)
                : std::uint64_t{1};
        auto index = frameTick / ticksPerFrame;
        index = animator.loop ? index % animator.frames.size()
                              : std::min<std::uint64_t>(index, animator.frames.size() - 1);
        spriteFrame = animator.frames.at(index);
      }

      const QImage &image = requirePreparedImage(sprite.assetId);
      const QSize imageSize = image.size();
      double fx = 0.0;
      double fy = 0.0;
      double fw = 0.0;
      double fh = 0.0;
      validateFrame(sprite.assetId, spriteFrame, imageSize, fx, fy, fw, fh);

      const double quadW = sprite.omittedFields_.test(1) ? 1.0 : sprite.width;
      const double quadH = sprite.omittedFields_.test(2) ? 1.0 : sprite.height;
      double sx = t.scaleX * quadW;
      double sy = t.scaleY * quadH;
      double x = t.x;
      double y = t.y;
      const double ca = std::cos(t.rotation);
      const double sa = std::sin(t.rotation);

      bool linear = false;
      if (const auto metaIt = assetMeta.find(std::string_view(sprite.assetId));
          metaIt != assetMeta.end()) {
        const auto &meta = metaIt->second;
        linear = meta.linearSampling;
        const bool framed = spriteFrame.has_value();
        const double sourceW =
            framed ? fw : (meta.hasTrimSourceWidth ? meta.trimSourceWidth : double(imageSize.width()));
        const double sourceH =
            framed ? fh : (meta.hasTrimSourceHeight ? meta.trimSourceHeight : double(imageSize.height()));
        const double cropX = framed ? 0.0 : meta.trimX;
        const double cropY = framed ? 0.0 : meta.trimY;
        const double ox = ((cropX + fw * 0.5) / sourceW - meta.pivotX) * sx;
        const double oy = (meta.pivotY - (cropY + fh * 0.5) / sourceH) * sy;
        x += ca * ox - sa * oy;
        y += sa * ox + ca * oy;
        sx *= fw / sourceW;
        sy *= fh / sourceH;
      }

      const double hxX = 0.5 * ca * sx;
      const double hxY = 0.5 * sa * sx;
      const double hyX = -0.5 * sa * sy;
      const double hyY = 0.5 * ca * sy;
      const double extentX = std::abs(hxX) + std::abs(hyX);
      const double extentY = std::abs(hxY) + std::abs(hyY);
      if (std::abs(x - cx) > halfViewW + extentX || std::abs(y - cy) > halfViewH + extentY) {
        continue;
      }

      const std::size_t quadCountSoFar = n.instanceStaging.size();
      if (quadCountSoFar + 1 > MaxQuads2D) {
        throw Error("resource_limit", "2D vertex budget exceeded");
      }

      QRhiShaderResourceBindings *srb = ensureSurfaceSrb(sprite.assetId, image, linear);
      markEntityRendered(source.index);

      ColorRgba color =
          sprite.tint.has_value() ? parseColorRgba(*sprite.tint) : ColorRgba{1.0F, 1.0F, 1.0F, 1.0F};
      color.a *= static_cast<float>(sprite.opacity.value_or(1.0));

      const double invW = 1.0 / double(imageSize.width());
      const double invH = 1.0 / double(imageSize.height());
      const auto uMin = static_cast<float>(fx * invW);
      const auto uMax = static_cast<float>((fx + fw) * invW);
      const auto vMin = static_cast<float>(fy * invH);
      const auto vMax = static_cast<float>((fy + fh) * invH);
      const bool flipX = sprite.flipX.value_or(false);
      const float uStart = flipX ? uMax : uMin;
      const float uSpan = flipX ? (uMin - uMax) : (uMax - uMin);

      const auto quadIndex = static_cast<std::uint32_t>(quadCountSoFar);
      pushWorldInstance(x, y, hxX, hxY, hyX, hyY, uStart, vMin, uSpan, vMax - vMin, color,
                        sprite.unlit.value_or(false) ? 1.0F : 0.0F);
      const bool additive = sprite.blend.has_value() &&
                            *sprite.blend == schema::NativeGame2dEntitySpriteBlend::Additive;
      appendBatch(srb, additive, -1, quadIndex);
      continue;
    }

    if (source.kind == SourceGroup::Kind::Tilemap) {
      const auto &entity = frame.entities[source.index];
      const auto &map = *entity.tilemap;
      const auto &t = n.worldTransformScratch[source.index];
      const double ca = std::cos(t.rotation);
      const double sa = std::sin(t.rotation);

      const auto metaIt = assetMeta.find(std::string_view(map.assetId));
      const ResolvedAssetMeta *meta = (metaIt != assetMeta.end()) ? &metaIt->second : nullptr;
      const bool linear = meta != nullptr && meta->linearSampling;

      const QImage *resolvedImage = nullptr;
      QSize imageSize;
      double invW = 0.0;
      double invH = 0.0;
      double unframedSourceW = 1.0;
      double unframedSourceH = 1.0;
      double unframedOffsetFactorX = 0.0;
      double unframedOffsetFactorY = 0.0;
      double unframedScaleFactorX = 1.0;
      double unframedScaleFactorY = 1.0;
      QRhiShaderResourceBindings *srb = nullptr;

      constexpr ColorRgba kWhite{1.0F, 1.0F, 1.0F, 1.0F};

      for (const auto &tile : map.tiles) {
        const double lx = tile.x * t.scaleX;
        const double ly = tile.y * t.scaleY;
        double x = t.x + ca * lx - sa * ly;
        double y = t.y + sa * lx + ca * ly;
        double sx = t.scaleX * tile.width;
        double sy = t.scaleY * tile.height;

        // Cheap pivot-safe early rejection before image lookup and frame validation (R4-7).
        if (meta == nullptr) {
          const double hxX = 0.5 * ca * sx;
          const double hxY = 0.5 * sa * sx;
          const double hyX = -0.5 * sa * sy;
          const double hyY = 0.5 * ca * sy;
          const double extentX = std::abs(hxX) + std::abs(hyX);
          const double extentY = std::abs(hxY) + std::abs(hyY);
          if (std::abs(x - cx) > halfViewW + extentX || std::abs(y - cy) > halfViewH + extentY) {
            continue;
          }
        } else {
          // Conservative bound covering pivot displacement (|0.5 - pivot| <= 0.5 + |pivot|)
          // so non-centered pivots are never prematurely culled.
          const double maxPivotX = std::max(0.5, std::abs(meta->pivotX) + 1.0);
          const double maxPivotY = std::max(0.5, std::abs(meta->pivotY) + 1.0);
          const double boundX =
              std::abs(ca * sx) * maxPivotX + std::abs(sa * sy) * maxPivotY;
          const double boundY =
              std::abs(sa * sx) * maxPivotX + std::abs(ca * sy) * maxPivotY;
          if (std::abs(x - cx) > halfViewW + boundX || std::abs(y - cy) > halfViewH + boundY) {
            continue;
          }
        }

        if (resolvedImage == nullptr) {
          resolvedImage = &requirePreparedImage(map.assetId);
          imageSize = resolvedImage->size();
          invW = 1.0 / double(imageSize.width());
          invH = 1.0 / double(imageSize.height());
          if (meta != nullptr) {
            unframedSourceW =
                meta->hasTrimSourceWidth ? meta->trimSourceWidth : double(imageSize.width());
            unframedSourceH =
                meta->hasTrimSourceHeight ? meta->trimSourceHeight : double(imageSize.height());
            unframedOffsetFactorX =
                (meta->trimX + double(imageSize.width()) * 0.5) / unframedSourceW - meta->pivotX;
            unframedOffsetFactorY =
                meta->pivotY - (meta->trimY + double(imageSize.height()) * 0.5) / unframedSourceH;
            unframedScaleFactorX = double(imageSize.width()) / unframedSourceW;
            unframedScaleFactorY = double(imageSize.height()) / unframedSourceH;
          }
        }

        double fx = 0.0;
        double fy = 0.0;
        double fw = 0.0;
        double fh = 0.0;
        validateFrame(map.assetId, tile.frame, imageSize, fx, fy, fw, fh);

        if (meta != nullptr) {
          double ox = 0.0;
          double oy = 0.0;
          if (tile.frame.has_value()) {
            ox = (0.5 - meta->pivotX) * sx;
            oy = (meta->pivotY - 0.5) * sy;
          } else {
            ox = unframedOffsetFactorX * sx;
            oy = unframedOffsetFactorY * sy;
            sx *= unframedScaleFactorX;
            sy *= unframedScaleFactorY;
          }
          x += ca * ox - sa * oy;
          y += sa * ox + ca * oy;
        }

        const double hxX = 0.5 * ca * sx;
        const double hxY = 0.5 * sa * sx;
        const double hyX = -0.5 * sa * sy;
        const double hyY = 0.5 * ca * sy;
        const double extentX = std::abs(hxX) + std::abs(hyX);
        const double extentY = std::abs(hxY) + std::abs(hyY);
        if (std::abs(x - cx) > halfViewW + extentX || std::abs(y - cy) > halfViewH + extentY) {
          continue;
        }

        accountCandidate(1U);
        const std::size_t quadCountSoFar = n.instanceStaging.size();
        if (quadCountSoFar + 1 > MaxQuads2D) {
          throw Error("resource_limit", "2D vertex budget exceeded");
        }

        if (srb == nullptr) {
          srb = ensureSurfaceSrb(map.assetId, *resolvedImage, linear);
        }
        markEntityRendered(source.index);

        const auto uMin = static_cast<float>(fx * invW);
        const auto uMax = static_cast<float>((fx + fw) * invW);
        const auto vMin = static_cast<float>(fy * invH);
        const auto vMax = static_cast<float>((fy + fh) * invH);
        const auto quadIndex = static_cast<std::uint32_t>(quadCountSoFar);
        pushWorldInstance(x, y, hxX, hxY, hyX, hyY, uMin, vMin, uMax - uMin, vMax - vMin, kWhite,
                          0.0F);
        appendBatch(srb, false, -1, quadIndex);
      }
      continue;
    }

    // Background source group: resolve asset, frame, UVs, sampling, and SRB ONCE; batch all tiles (R4-3, R4-6).
    const auto &background = backgrounds[source.index];
    const double bw = background.width;
    const double bh = background.height;
    const double parallaxX =
        (background.omittedFields_.test(6) || background.parallax.omittedFields_.test(0))
            ? 1.0
            : background.parallax.x;
    const double parallaxY =
        (background.omittedFields_.test(6) || background.parallax.omittedFields_.test(1))
            ? 1.0
            : background.parallax.y;
    const double originX =
        background.origin.x + (1.0 - parallaxX) * cx + background.scrollRate.x * seconds;
    const double originY =
        background.origin.y + (1.0 - parallaxY) * cy + background.scrollRate.y * seconds;
    const auto mode = background.mode;
    const bool rx = mode != schema::NativeGame2dSceneBackgroundsItemMode::None;
    const bool ry = mode == schema::NativeGame2dSceneBackgroundsItemMode::Repeat ||
                    mode == schema::NativeGame2dSceneBackgroundsItemMode::Mirror;
    const bool mirror = mode == schema::NativeGame2dSceneBackgroundsItemMode::Mirror;
    const double lowX = rx ? std::floor((cx - halfViewW - originX) / bw) : 0.0;
    const double highX = rx ? std::ceil((cx + halfViewW - originX) / bw) : 0.0;
    const double lowY = ry ? std::floor((cy - halfViewH - originY) / bh) : 0.0;
    const double highY = ry ? std::ceil((cy + halfViewH - originY) / bh) : 0.0;
    const double spanX = highX - lowX + 1.0;
    const double spanY = highY - lowY + 1.0;
    if (!std::isfinite(lowX) || !std::isfinite(highX) || !std::isfinite(lowY) ||
        !std::isfinite(highY) || std::abs(lowX) > 1e9 || std::abs(highX) > 1e9 ||
        std::abs(lowY) > 1e9 || std::abs(highY) > 1e9 || spanX * spanY > 100000.0) {
      throw Error("resource_limit", "Background repeat budget exceeded");
    }
    const int minx = int(lowX);
    const int maxx = int(highX);
    const int miny = int(lowY);
    const int maxy = int(highY);
    if (minx > maxx || miny > maxy) {
      continue;
    }

    const std::size_t bgCandidates =
        static_cast<std::size_t>(maxx - minx + 1) * static_cast<std::size_t>(maxy - miny + 1);
    accountCandidate(bgCandidates);

    const QImage &image = requirePreparedImage(background.assetId);
    const QSize imageSize = image.size();
    double fx = 0.0;
    double fy = 0.0;
    double fw = 0.0;
    double fh = 0.0;
    validateFrame(background.assetId, background.frame, imageSize, fx, fy, fw, fh);

    bool linear = false;
    if (background.sampling.has_value()) {
      linear = (*background.sampling == schema::NativeGame2dSceneBackgroundsItemSampling::Linear);
    } else if (const auto metaIt = assetMeta.find(std::string_view(background.assetId));
               metaIt != assetMeta.end()) {
      linear = metaIt->second.linearSampling;
    }

    const double invW = 1.0 / double(imageSize.width());
    const double invH = 1.0 / double(imageSize.height());
    const auto uMin = static_cast<float>(fx * invW);
    const auto uMax = static_cast<float>((fx + fw) * invW);
    const auto vMin = static_cast<float>(fy * invH);
    const auto vMax = static_cast<float>((fy + fh) * invH);
    const float uSpanNormal = uMax - uMin;
    const float uSpanFlipped = uMin - uMax;
    const float vSpanNormal = vMax - vMin;
    const float vSpanFlipped = vMin - vMax;

    const double halfBw = 0.5 * bw;
    const double halfBh = 0.5 * bh;
    const double absHalfBw = std::abs(halfBw);
    const double absHalfBh = std::abs(halfBh);
    const auto bgBoundary = static_cast<std::int64_t>(source.index);
    QRhiShaderResourceBindings *srb = nullptr;
    constexpr ColorRgba kWhite{1.0F, 1.0F, 1.0F, 1.0F};

    for (int iy = miny; iy <= maxy; ++iy) {
      const double ty = originY + double(iy) * bh;
      if (std::abs(ty - cy) > halfViewH + absHalfBh) {
        continue;
      }
      const bool flipY = mirror && (iy % 2 != 0);
      const float vStart = flipY ? vMax : vMin;
      const float vSpan = flipY ? vSpanFlipped : vSpanNormal;
      for (int ix = minx; ix <= maxx; ++ix) {
        const double tx = originX + double(ix) * bw;
        if (std::abs(tx - cx) > halfViewW + absHalfBw) {
          continue;
        }
        const std::size_t quadCountSoFar = n.instanceStaging.size();
        if (quadCountSoFar + 1 > MaxQuads2D) {
          throw Error("resource_limit", "2D vertex budget exceeded");
        }
        if (srb == nullptr) {
          srb = ensureSurfaceSrb(background.assetId, image, linear);
        }
        const bool flipX = mirror && (ix % 2 != 0);
        const float uStart = flipX ? uMax : uMin;
        const float uSpan = flipX ? uSpanFlipped : uSpanNormal;
        const auto quadIndex = static_cast<std::uint32_t>(quadCountSoFar);
        pushWorldInstance(tx, ty, halfBw, 0.0, 0.0, halfBh, uStart, vStart, uSpan, vSpan, kWhite,
                          1.0F);
        appendBatch(srb, false, bgBoundary, quadIndex);
      }
    }
  }

  // Resolve scene lighting pointer once for both overlays and lighting UBO.
  const schema::NativeGame2dSceneLighting *sceneLighting = nullptr;
  if (activeScene != nullptr && activeScene->lighting.has_value()) {
    sceneLighting = &*activeScene->lighting;
  } else if (document.lighting.has_value()) {
    sceneLighting = &*document.lighting;
  }

  // 11. Opt-in editor overlays (zero trig per segment, cached circle directions, O(1) transforms).
  if (overlay_.mask != OverlayNone) {
    if (!n.whiteTextureUploaded) {
      QImage white(1, 1, QImage::Format_RGBA8888_Premultiplied);
      white.fill(Qt::white);
      tx.batch()->uploadTexture(n.layoutTexture.get(), white);
      stageWhiteTextureUpload = true;
      ++frameTextureUploads;
    }
    QRhiShaderResourceBindings *overlaySrb = n.layoutSrb.get();

    const double pixelWorld =
        std::max(width / std::max(1, size.width()), height / std::max(1, size.height()));
    const double thinLine = pixelWorld * 1.25;
    const double mediumLine = pixelWorld * 1.75;
    const double boldLine = pixelWorld * 2.5;

    const auto emitOverlaySegment = [&](double x0, double y0, double x1, double y1,
                                        double thickness, float r, float g, float b, float a) {
      const double dx = x1 - x0;
      const double dy = y1 - y0;
      const double lenSq = dx * dx + dy * dy;
      if (!std::isfinite(lenSq) || lenSq <= 1e-12) {
        return;
      }
      const double invLen = 1.0 / std::sqrt(lenSq);
      const double mx = (x0 + x1) * 0.5;
      const double my = (y0 + y1) * 0.5;
      const double hxX = 0.5 * dx;
      const double hxY = 0.5 * dy;
      const double halfT = 0.5 * thickness;
      const double hyX = -dy * invLen * halfT;
      const double hyY = dx * invLen * halfT;
      const double extentX = std::abs(hxX) + std::abs(hyX);
      const double extentY = std::abs(hxY) + std::abs(hyY);
      if (std::abs(mx - cx) > halfViewW + extentX || std::abs(my - cy) > halfViewH + extentY) {
        return;
      }
      const std::size_t quadCountSoFar = n.instanceStaging.size();
      if (quadCountSoFar + 2 > MaxQuads2D) {
        return;
      }
      const auto quadIndex = static_cast<std::uint32_t>(quadCountSoFar);
      pushWorldInstance(mx, my, hxX, hxY, hyX, hyY, 0.5F, 0.5F, 0.0F, 0.0F, {r, g, b, a}, 1.0F);
      appendBatch(overlaySrb, false, -1, quadIndex);
    };

    const auto emitOverlayRect = [&](double rx, double ry, double rw, double rh, double rot,
                                     double thickness, float r, float g, float b, float a) {
      const double hx = std::max(pixelWorld * 4.0, std::abs(rw) * 0.5);
      const double hy = std::max(pixelWorld * 4.0, std::abs(rh) * 0.5);
      const double ca = std::cos(rot);
      const double sa = std::sin(rot);
      const double extentX = std::abs(ca * hx) + std::abs(sa * hy) + thickness;
      const double extentY = std::abs(sa * hx) + std::abs(ca * hy) + thickness;
      if (std::abs(rx - cx) > halfViewW + extentX || std::abs(ry - cy) > halfViewH + extentY) {
        return;
      }
      const auto pt = [&](double lx, double ly) -> std::pair<double, double> {
        return {rx + ca * lx - sa * ly, ry + sa * lx + ca * ly};
      };
      const auto c0 = pt(-hx, -hy);
      const auto c1 = pt(hx, -hy);
      const auto c2 = pt(hx, hy);
      const auto c3 = pt(-hx, hy);
      emitOverlaySegment(c0.first, c0.second, c1.first, c1.second, thickness, r, g, b, a);
      emitOverlaySegment(c1.first, c1.second, c2.first, c2.second, thickness, r, g, b, a);
      emitOverlaySegment(c2.first, c2.second, c3.first, c3.second, thickness, r, g, b, a);
      emitOverlaySegment(c3.first, c3.second, c0.first, c0.second, thickness, r, g, b, a);
    };

    const auto emitOverlayCircle = [&](double ox, double oy, double radius, double thickness,
                                       float r, float g, float b, float a) {
      if (radius <= 0.0) {
        return;
      }
      const double pad = radius + thickness * 0.5;
      if (std::abs(ox - cx) > halfViewW + pad || std::abs(oy - cy) > halfViewH + pad) {
        return;
      }
      const auto &pts = overlayCircleUnitPts();
      double px = ox + pts[0].first * radius;
      double py = oy + pts[0].second * radius;
      for (int i = 1; i <= OverlayCircleSegments; ++i) {
        const auto &dir = pts[static_cast<std::size_t>(i)];
        const double nx = ox + dir.first * radius;
        const double ny = oy + dir.second * radius;
        emitOverlaySegment(px, py, nx, ny, thickness, r, g, b, a);
        px = nx;
        py = ny;
      }
    };

    if ((overlay_.mask & OverlayGrid) != 0U) {
      double step = 1.0;
      const double span = std::max(width, height);
      while (span / step > 80.0) {
        step *= 2.0;
      }
      const double minX = cx - halfViewW;
      const double maxX = cx + halfViewW;
      const double minY = cy - halfViewH;
      const double maxY = cy + halfViewH;
      const auto ixStart = static_cast<long long>(std::floor(minX / step));
      const auto ixEnd = static_cast<long long>(std::ceil(maxX / step));
      const auto iyStart = static_cast<long long>(std::floor(minY / step));
      const auto iyEnd = static_cast<long long>(std::ceil(maxY / step));
      for (long long ix = ixStart; ix <= ixEnd; ++ix) {
        if (ix == 0) {
          continue;
        }
        const double x = double(ix) * step;
        const bool major = (ix % 5 == 0);
        emitOverlaySegment(x, minY, x, maxY, thinLine, major ? 0.52F : 0.40F, major ? 0.56F : 0.44F,
                           major ? 0.64F : 0.52F, major ? 0.34F : 0.22F);
      }
      for (long long iy = iyStart; iy <= iyEnd; ++iy) {
        if (iy == 0) {
          continue;
        }
        const double y = double(iy) * step;
        const bool major = (iy % 5 == 0);
        emitOverlaySegment(minX, y, maxX, y, thinLine, major ? 0.52F : 0.40F, major ? 0.56F : 0.44F,
                           major ? 0.64F : 0.52F, major ? 0.34F : 0.22F);
      }
      emitOverlaySegment(minX, 0.0, maxX, 0.0, mediumLine, 0.88F, 0.32F, 0.32F, 0.62F);
      emitOverlaySegment(0.0, minY, 0.0, maxY, mediumLine, 0.32F, 0.77F, 0.42F, 0.62F);
    }

    if ((overlay_.mask & OverlayColliders) != 0U) {
      for (std::size_t i = 0; i < entityCount; ++i) {
        const auto &entity = frame.entities[i];
        if (!entity.collider2d.has_value()) {
          continue;
        }
        const auto &col = *entity.collider2d;
        const auto &t = n.worldTransformScratch[i];
        const float r = col.sensor ? 0.24F : 0.28F;
        const float g = col.sensor ? 0.84F : 0.86F;
        const float b = col.sensor ? 0.76F : 0.48F;
        emitOverlayRect(t.x, t.y, col.width * t.scaleX, col.height * t.scaleY, t.rotation,
                        mediumLine, r, g, b, 0.90F);
      }
    }

    if ((overlay_.mask & OverlayLights) != 0U) {
      const double cross = pixelWorld * 6.0;
      if (sceneLighting != nullptr) {
        for (const auto &p : sceneLighting->points) {
          emitOverlayCircle(p.x, p.y, std::max(0.1, p.radius), mediumLine, 0.98F, 0.80F, 0.28F,
                            0.65F);
          emitOverlaySegment(p.x - cross, p.y, p.x + cross, p.y, mediumLine, 0.98F, 0.80F, 0.28F,
                             0.95F);
          emitOverlaySegment(p.x, p.y - cross, p.x, p.y + cross, mediumLine, 0.98F, 0.80F, 0.28F,
                             0.95F);
        }
      }
      for (std::size_t i = 0; i < entityCount; ++i) {
        const auto &entity = frame.entities[i];
        if (!entity.light2d.has_value()) {
          continue;
        }
        const auto &l = *entity.light2d;
        const auto [px, py] = resolveLightWorldPos(n.worldTransformScratch[i], l);
        emitOverlayCircle(px, py, std::max(0.1, l.radius), mediumLine, 0.98F, 0.80F, 0.28F, 0.72F);
        emitOverlaySegment(px - cross, py, px + cross, py, mediumLine, 0.98F, 0.80F, 0.28F, 0.95F);
        emitOverlaySegment(px, py - cross, px, py + cross, mediumLine, 0.98F, 0.80F, 0.28F, 0.95F);
      }
    }

    if ((overlay_.mask & OverlayCameras) != 0U) {
      const double cross = pixelWorld * 6.0;
      for (std::size_t i = 0; i < entityCount; ++i) {
        const auto &entity = frame.entities[i];
        if (!entity.camera2d.has_value()) {
          continue;
        }
        const auto &cam = *entity.camera2d;
        const auto &t = n.worldTransformScratch[i];
        const double z = (cam.zoom > 0.0) ? cam.zoom : 1.0;
        const double cw = (cam.width > 0.0 ? cam.width : 16.0) / z;
        const double ch = (cam.height > 0.0 ? cam.height : 9.0) / z;
        emitOverlayRect(t.x, t.y, cw, ch, t.rotation, mediumLine, 0.35F, 0.82F, 0.98F, 0.90F);
        emitOverlaySegment(t.x - cross, t.y, t.x + cross, t.y, mediumLine, 0.35F, 0.82F, 0.98F,
                           0.95F);
        emitOverlaySegment(t.x, t.y - cross, t.x, t.y + cross, mediumLine, 0.35F, 0.82F, 0.98F,
                           0.95F);
      }
    }

    if (!overlay_.selectedEntityId.empty() &&
        (overlay_.mask & (OverlaySelection | OverlayGizmo)) != 0U) {
      for (std::size_t i = 0; i < entityCount; ++i) {
        const auto &entity = frame.entities[i];
        if (entity.id != overlay_.selectedEntityId) {
          continue;
        }
        const auto &t = n.worldTransformScratch[i];
        if ((overlay_.mask & OverlaySelection) != 0U) {
          double bw = std::abs(t.scaleX);
          double bh = std::abs(t.scaleY);
          if (entity.sprite.has_value()) {
            const double sw = entity.sprite->omittedFields_.test(1) ? 1.0 : entity.sprite->width;
            const double sh = entity.sprite->omittedFields_.test(2) ? 1.0 : entity.sprite->height;
            bw = std::abs(sw * t.scaleX);
            bh = std::abs(sh * t.scaleY);
          } else if (entity.collider2d.has_value()) {
            bw = std::abs(entity.collider2d->width * t.scaleX);
            bh = std::abs(entity.collider2d->height * t.scaleY);
          }
          emitOverlayRect(t.x, t.y, std::max(bw, pixelWorld * 16.0),
                          std::max(bh, pixelWorld * 16.0), t.rotation, boldLine, 0.22F, 0.80F,
                          1.00F, 0.95F);
        }
        if ((overlay_.mask & OverlayGizmo) != 0U) {
          const double armLen = std::max(pixelWorld * 56.0, std::min(width, height) * 0.12);
          const double basisAngle = (overlay_.coordinateSpace == "local") ? t.rotation : 0.0;
          const double ux = std::cos(basisAngle);
          const double uy = std::sin(basisAngle);
          const double vx = -uy;
          const double vy = ux;
          if (overlay_.transformTool == "rotate") {
            const bool hovered = (overlay_.hoveredAxis == 3);
            emitOverlayCircle(t.x, t.y, armLen * 0.85, boldLine, hovered ? 0.961F : 0.310F,
                              hovered ? 0.773F : 0.557F, hovered ? 0.259F : 0.969F, 1.0F);
          } else {
            const bool isScale = (overlay_.transformTool == "scale");
            const auto drawAxis = [&](double dx, double dy, double px, double py, int axisId,
                                      float r, float g, float b) {
              const bool hovered = (overlay_.hoveredAxis == axisId);
              const float cr = hovered ? 0.961F : r;
              const float cg = hovered ? 0.773F : g;
              const float cb2 = hovered ? 0.259F : b;
              const double tipX = t.x + dx * armLen;
              const double tipY = t.y + dy * armLen;
              emitOverlaySegment(t.x, t.y, tipX, tipY, boldLine, cr, cg, cb2, 1.0F);
              if (isScale) {
                const double cap = armLen * 0.14;
                emitOverlayRect(tipX, tipY, cap, cap, basisAngle, boldLine, cr, cg, cb2, 1.0F);
              } else {
                const double headBack = armLen * 0.80;
                const double headHalf = armLen * 0.11;
                const double bx = t.x + dx * headBack;
                const double by = t.y + dy * headBack;
                emitOverlaySegment(tipX, tipY, bx + px * headHalf, by + py * headHalf, boldLine, cr,
                                   cg, cb2, 1.0F);
                emitOverlaySegment(tipX, tipY, bx - px * headHalf, by - py * headHalf, boldLine, cr,
                                   cg, cb2, 1.0F);
              }
            };
            drawAxis(ux, uy, vx, vy, 1, 0.878F, 0.322F, 0.322F);   // X red
            drawAxis(vx, vy, -ux, -uy, 2, 0.322F, 0.769F, 0.416F); // Y green
          }
        }
        break;
      }
    }
  }

  // 12. Cached HUD rasterization & empty-HUD fullscreen elimination (R4-1).
  const auto &hudWidgets = !document.hud.empty() ? document.hud : frame.hud;
  n.hudWidgetScratch.clear();
  for (const auto &widget : hudWidgets) {
    if (const auto *button = std::get_if<schema::NativeGameHudWidgetButton>(&widget)) {
      n.hudWidgetScratch.push_back(
          {true, button->bounds, formatHudText(button->text, frame)});
    } else if (const auto *text = std::get_if<schema::NativeGameHudWidgetText>(&widget)) {
      n.hudWidgetScratch.push_back(
          {false, text->bounds, formatHudText(text->text, frame)});
    }
  }
  const bool hasHud = !n.hudWidgetScratch.empty();
  bool hudKeyChanged = false;
  if (hasHud) {
    const bool hudMatchesCommitted = n.hasCommittedHud && n.hudSurface.texture &&
                                     n.committedHudSize == size &&
                                     n.committedHudWidgets == n.hudWidgetScratch;
    QRhiShaderResourceBindings *hudSrb = nullptr;
    if (hudMatchesCommitted) {
      hudSrb = n.hudSurface.bindings[1].get();
    } else {
      hudKeyChanged = true;
      const QImage hudImage = paintHudResolved(n.hudWidgetScratch, size);
      ++n.stats.hudRasterizations;
      if (!n.hudSurface.texture || n.committedHudSize != size) {
        State::Surface stagedHud;
        stagedHud.texture.reset(rhi->newTexture(QRhiTexture::RGBA8, size));
        if (!stagedHud.texture->create()) {
          throw Error("render", "2D HUD texture unavailable");
        }
        // HUD always samples linearly; create only the linear SRB (R4-14).
        stagedHud.bindings[1] = createSrbForTexture(stagedHud.texture.get(), true);
        tx.batch()->uploadTexture(stagedHud.texture.get(), hudImage);
        ++frameHudUploads;
        hudSrb = stagedHud.bindings[1].get();
        pendingHudSurface = std::move(stagedHud);
      } else {
        tx.batch()->uploadTexture(n.hudSurface.texture.get(), hudImage);
        ++frameHudUploads;
        hudSrb = n.hudSurface.bindings[1].get();
      }
    }

    const std::size_t quadCountSoFar = n.instanceStaging.size();
    if (quadCountSoFar + 1 > MaxQuads2D) {
      throw Error("resource_limit", "2D vertex budget exceeded");
    }
    const auto quadIndex = static_cast<std::uint32_t>(quadCountSoFar);
    n.instanceStaging.push_back(SpriteInstance{
        corrXT,
        corrYT,
        0.0F,
        0.0F,
        corrXX,
        corrYX,
        0.0F,
        0.0F,
        corrXY,
        corrYY,
        0.0F,
        0.0F,
        0.0F,
        0.0F,
        1.0F,
        1.0F,
        1.0F,
        1.0F,
        1.0F,
        1.0F,
        1.0F,
    });
    appendBatch(hudSrb, false, -2, quadIndex);
  }

  // 13. Bounded nearest-light selection & unchanged UBO upload skip (R4-9).
  const std::size_t staticLightCount = sceneLighting != nullptr ? sceneLighting->points.size() : 0U;
  if (staticLightCount > MaxPointLights2D) {
    throw Error("resource_limit", "2D point light budget exceeded");
  }

  std::array<float, 260> lighting{};
  ColorRgba ambientColor{1.0F, 1.0F, 1.0F, 1.0F};
  float ambientIntensity = 1.0F;
  if (sceneLighting != nullptr && !sceneLighting->omittedFields_.test(0)) {
    const auto &ambient = sceneLighting->ambient;
    if (!ambient.omittedFields_.test(0) && !ambient.color.empty()) {
      ambientColor = parseColorRgba(ambient.color);
    }
    if (!ambient.omittedFields_.test(1)) {
      ambientIntensity = static_cast<float>(ambient.intensity);
    }
  }
  lighting[0] = ambientColor.r * ambientIntensity;
  lighting[1] = ambientColor.g * ambientIntensity;
  lighting[2] = ambientColor.b * ambientIntensity;

  for (std::size_t i = 0; i < staticLightCount; ++i) {
    const auto &p = sceneLighting->points[i];
    const auto c = parseColorRgba(p.color);
    const float falloff = p.omittedFields_.test(5) ? 1.0F : static_cast<float>(p.falloff);
    const std::size_t o = 4U + i * 8U;
    lighting[o + 0] = static_cast<float>(p.x);
    lighting[o + 1] = static_cast<float>(p.y);
    lighting[o + 2] = static_cast<float>(p.radius);
    lighting[o + 3] = falloff;
    lighting[o + 4] = c.r;
    lighting[o + 5] = c.g;
    lighting[o + 6] = c.b;
    lighting[o + 7] = static_cast<float>(p.intensity);
  }

  const std::size_t remainingSlots = MaxPointLights2D - staticLightCount;
  std::size_t selectedEntityLights = 0;
  if (remainingSlots > 0) {
    struct EntityLightCandidate {
      double dist = 0.0;
      std::size_t entityIndex = 0;
      double px = 0.0;
      double py = 0.0;
    };
    std::array<EntityLightCandidate, MaxPointLights2D> selected{};
    for (std::size_t i = 0; i < entityCount; ++i) {
      const auto &entity = frame.entities[i];
      if (!entity.light2d.has_value()) {
        continue;
      }
      const auto [px, py] = resolveLightWorldPos(n.worldTransformScratch[i], *entity.light2d);
      const double dx = px - cx;
      const double dy = py - cy;
      const double dist = dx * dx + dy * dy;
      if (selectedEntityLights == remainingSlots && !(dist < selected[remainingSlots - 1].dist)) {
        continue;
      }
      std::size_t pos =
          (selectedEntityLights < remainingSlots) ? selectedEntityLights++ : (remainingSlots - 1);
      while (pos > 0 && dist < selected[pos - 1].dist) {
        selected[pos] = selected[pos - 1];
        --pos;
      }
      selected[pos] = {dist, i, px, py};
    }
    for (std::size_t i = 0; i < selectedEntityLights; ++i) {
      const auto &cand = selected[i];
      const auto &l = *frame.entities[cand.entityIndex].light2d;
      const auto c = parseColorRgba(l.color);
      const float falloff = l.omittedFields_.test(3) ? 1.0F : static_cast<float>(l.falloff);
      const std::size_t o = 4U + (staticLightCount + i) * 8U;
      lighting[o + 0] = static_cast<float>(cand.px);
      lighting[o + 1] = static_cast<float>(cand.py);
      lighting[o + 2] = static_cast<float>(l.radius);
      lighting[o + 3] = falloff;
      lighting[o + 4] = c.r;
      lighting[o + 5] = c.g;
      lighting[o + 6] = c.b;
      lighting[o + 7] = static_cast<float>(l.intensity);
    }
  }

  const std::size_t totalLights = staticLightCount + selectedEntityLights;
  lighting[3] = static_cast<float>(totalLights);

  const bool lightingChanged = !n.hasUploadedLighting || n.lastUploadedLighting != lighting;
  if (lightingChanged) {
    tx.batch()->updateDynamicBuffer(n.lights.get(), 0, sizeof(lighting), lighting.data());
  }

  // 14. Ensure dynamic instance buffer capacity & required pipelines BEFORE beginPass.
  const std::size_t neededQuads = n.instanceStaging.size();
  std::size_t pendingQuadCapacity = n.quadCapacity;
  if (neededQuads > n.quadCapacity) {
    std::size_t newCapacity = std::max<std::size_t>(InitialQuadCapacity2D, n.quadCapacity);
    while (newCapacity < neededQuads) {
      newCapacity = std::min<std::size_t>(MaxQuads2D, newCapacity * 2);
    }
    pendingInstances.reset(
        rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::VertexBuffer,
                       static_cast<quint32>(newCapacity * sizeof(SpriteInstance))));
    if (!pendingInstances->create()) {
      throw Error("render", "2D buffers unavailable");
    }
    pendingQuadCapacity = newCapacity;
  }

  {
    bool needAlpha = false;
    bool needAdditive = false;
    for (const auto &batch : n.batches) {
      if (batch.additive) {
        needAdditive = true;
      } else {
        needAlpha = true;
      }
    }
    if (needAlpha) {
      ensurePipeline(false);
    }
    if (needAdditive) {
      ensurePipeline(true);
    }
  }

  QRhiBuffer *activeInstances = pendingInstances ? pendingInstances.get() : n.instances.get();
  const std::size_t uploadedInstanceBytes = neededQuads * sizeof(SpriteInstance);
  if (uploadedInstanceBytes > 0) {
    tx.batch()->updateDynamicBuffer(activeInstances, 0, static_cast<quint32>(uploadedInstanceBytes),
                                    n.instanceStaging.data());
  }

  // 15. Commit upload batch and publish staged resources + cache markers atomically.
  QRhiResourceUpdateBatch *committedBatch = tx.takeBatch();
  if (pendingInstances) {
    n.instances = std::move(pendingInstances);
    n.quadCapacity = pendingQuadCapacity;
  }
  if (pendingHudSurface.has_value()) {
    n.hudSurface = std::move(*pendingHudSurface);
    pendingHudSurface.reset();
  } else if (!hasHud && n.hudSurface.texture) {
    n.hudSurface = {};
    n.committedHudSize = {};
    n.committedHudWidgets.clear();
    n.hasCommittedHud = false;
  }
  if (hasHud && hudKeyChanged) {
    n.committedHudSize = size;
    n.committedHudWidgets = n.hudWidgetScratch;
    n.hasCommittedHud = true;
  }
  n.unitQuadUploaded = true;
  if (stageWhiteTextureUpload) {
    n.whiteTextureUploaded = true;
  }
  if (lightingChanged) {
    n.lastUploadedLighting = lighting;
    n.hasUploadedLighting = true;
    ++n.stats.lightUboUploads;
  }
  n.stats.textureUploads += frameTextureUploads;
  n.stats.srbCreates += frameSrbCreates;
  n.stats.hudUploads += frameHudUploads;
  n.stats.lastUploadedInstanceBytes = uploadedInstanceBytes;

  recordDrawPass(committedBatch, size);

  RenderReport report;
  report.dimension = "2d";
  report.tick = frameTick;
  report.drawCalls = n.batches.size();
  report.entitiesRendered = renderedEntityCount;
  report.vertices = neededQuads * 6;
  report.pointLights = totalLights;
  report.preparedImages = images ? images->size() : std::size_t{0};

  if (hasValidSubmissionKey) {
    n.hasCommittedSubmission = true;
    n.lastSubmissionKey = *submissionKey;
    n.lastSubmissionSize = size;
    n.lastSubmissionOverlay = overlay_;
    n.lastSubmissionClipCorr = correction;
    n.lastSubmissionResourceGen = n.deviceGeneration;
    n.lastSubmissionTick = frame.tick;
    n.lastSubmissionScore = frame.score;
    n.lastSubmissionHealth = frame.health;
    n.lastSubmissionEntityCount = entityCount;
    n.lastSubmissionSceneId = sceneId;
    n.lastCommittedReport = report;
  }

  return report;
}
} // namespace nodetool::game
