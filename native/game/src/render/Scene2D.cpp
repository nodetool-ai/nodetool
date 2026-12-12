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
#include <QVector3D>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <map>
#include <numbers>
#include <optional>
#include <string>
#include <string_view>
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

struct SpriteVertex {
  float x, y, u, v, r, g, b, a, wx, wy, unlit;
};

struct Batch {
  std::uint32_t firstQuad = 0;
  std::uint32_t quadCount = 0;
  std::string asset;
  bool linear = false;
  bool additive = false;
  bool unlit = false;
  bool batchable = true;
};

struct DrawQuad {
  std::string_view assetId;
  std::optional<schema::NativeGame2dEntitySpriteFrame> frame;
  double width = 1.0;
  double height = 1.0;
  bool background = false;
  std::string_view tint = "white";
  float opacity = 1.0f;
  bool flipX = false;
  bool flipY = false;
  bool unlit = false;
  std::optional<bool> linearSampling;
  bool additive = false;
};

struct PointLight2D {
  float x = 0.0f;
  float y = 0.0f;
  float radius = 0.0f;
  float falloff = 1.0f;
  float r = 1.0f;
  float g = 1.0f;
  float b = 1.0f;
  float intensity = 0.0f;
};

void decodePreparedImage(PreparedAssets &assets, const std::string &id,
                         const std::optional<schema::NativeGame2dAssetTrim> &trim,
                         RenderImages &result, std::size_t &total) {
  const auto bytes = assets.bytes(id);
  QByteArray encoded(reinterpret_cast<const char *>(bytes->data()),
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
    throw Error("render", "2D shader unavailable");
  }
  auto result = QShader::fromSerialized(file.readAll());
  if (!result.isValid()) {
    throw Error("render", "Invalid 2D shader");
  }
  return result;
}

QColor parseColor(std::string_view value, const char *fallback = "white") {
  if (value.empty()) {
    return QColor(fallback);
  }
  QColor result(QString::fromUtf8(value.data(), static_cast<qsizetype>(value.size())));
  return result.isValid() ? result : QColor(fallback);
}

QString formatHudText(QString text, const schema::NativeFrame2D &frame) {
  const auto tick = static_cast<qulonglong>(std::max<std::int64_t>(0, frame.tick));
  text.replace(QStringLiteral("{tick}"), QString::number(tick));
  text.replace(QStringLiteral("{score}"), QString::number(frame.score));
  text.replace(QStringLiteral("{health}"), QString::number(frame.health));
  return text;
}

QImage paintHudTyped(std::span<const schema::NativeGameHudWidget> widgets,
                     const schema::NativeFrame2D &frame, QSize size) {
  QImage image(size, QImage::Format_RGBA8888_Premultiplied);
  image.fill(Qt::transparent);
  QPainter painter(&image);
  painter.setRenderHint(QPainter::Antialiasing);
  painter.setFont(QFont(QStringLiteral("Sans Serif"), 14));
  const auto drawWidget = [&](bool isButton, const std::array<double, 4> &bounds,
                              const std::string &text) {
    const QRectF rect(bounds[0] * size.width(), bounds[1] * size.height(), bounds[2] * size.width(),
                      bounds[3] * size.height());
    if (isButton) {
      painter.setPen(QColor(155, 163, 178));
      painter.setBrush(QColor(40, 46, 58, 240));
      painter.drawRoundedRect(rect, 4, 4);
    }
    painter.setPen(QColor(244, 246, 250));
    painter.drawText(rect.adjusted(8, 0, -8, 0), Qt::AlignVCenter | Qt::AlignLeft,
                     formatHudText(QString::fromStdString(text), frame));
  };
  for (const auto &widget : widgets) {
    if (const auto *button = std::get_if<schema::NativeGameHudWidgetButton>(&widget)) {
      drawWidget(true, button->bounds, button->text);
    } else if (const auto *text = std::get_if<schema::NativeGameHudWidgetText>(&widget)) {
      drawWidget(false, text->bounds, text->text);
    }
  }
  return image;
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

struct Scene2D::State {
  QRhi *rhi = nullptr;
  int samples = 0;
  // Shared with GameViewport/editor so immutable decoded images are reused
  // across frames without duplicating raster buffers on the render thread.
  std::shared_ptr<const RenderImages> images;
  std::unique_ptr<QRhiBuffer> vertices, indices, lights;
  std::size_t quadCapacity = 0;
  std::vector<SpriteVertex> vertexStaging;
  std::vector<std::uint32_t> indexStaging;
  std::vector<Batch> batches;
  std::array<std::unique_ptr<QRhiSampler>, 2> samplers;
  struct Surface {
    std::unique_ptr<QRhiTexture> texture;
    std::array<std::unique_ptr<QRhiShaderResourceBindings>, 2> bindings;
  };
  std::map<std::string, Surface> surfaces;
  std::array<std::unique_ptr<QRhiGraphicsPipeline>, 2> pipelines;
  QSize hudSize;

  // Thread affinity: Qt RHI render thread only.
  // Scoped transactional owner of a QRhiResourceUpdateBatch for Scene2D.
  // Returns the unsubmitted batch to QRhi and rolls back newly staged surfaces
  // and cache markers if frame preparation throws before beginPass() consumes
  // the batch.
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
    void markHudRecreated() noexcept { hudRecreated_ = true; }
    void recordSurface(std::string id) { stagedSurfaces_.push_back(std::move(id)); }

  private:
    void rollback() noexcept {
      // Return the unsubmitted batch to QRhi before destroying any textures it
      // references.
      guard_.reset();
      if (imagesReloaded_) {
        for (auto &pipeline : state_.pipelines) {
          pipeline.reset();
        }
        state_.surfaces.clear();
        state_.hudSize = {};
        state_.images.reset();
        return;
      }
      if (hudRecreated_) {
        for (auto &pipeline : state_.pipelines) {
          pipeline.reset();
        }
        state_.surfaces.erase("\1hud");
        state_.hudSize = {};
      }
      for (const auto &id : stagedSurfaces_) {
        state_.surfaces.erase(id);
      }
    }

    State &state_;
    ResourceUpdateBatchGuard guard_;
    bool committed_ = false;
    bool imagesReloaded_ = false;
    bool hudRecreated_ = false;
    std::vector<std::string> stagedSurfaces_;
  };
};

Scene2D::Scene2D() : state_(std::make_unique<State>()) {}
Scene2D::~Scene2D() = default;

void Scene2D::setEditorOverlay(EditorOverlayState state) { overlay_ = std::move(state); }

const EditorOverlayState &Scene2D::editorOverlay() const { return overlay_; }

RenderReport Scene2D::renderTyped(QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *target,
                                  const schema::NativeGame2dDocument &document,
                                  const schema::NativeFrame2D &frame,
                                  const std::shared_ptr<const RenderImages> &images) {
  auto &s = *state_;
  if (s.rhi != rhi || s.samples != target->sampleCount()) {
    auto next = std::make_unique<State>();
    next->rhi = rhi;
    next->samples = target->sampleCount();
    next->lights.reset(
        rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::UniformBuffer, 65 * 4 * sizeof(float)));
    if (!next->lights->create()) {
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
    state_ = std::move(next);
  }
  auto &n = *state_;
  State::UploadTransaction tx(n, rhi->nextResourceUpdateBatch());
  const auto addSurface = [&](const std::string &id, const QImage &image) {
    State::Surface surface;
    surface.texture.reset(rhi->newTexture(QRhiTexture::RGBA8, image.size()));
    if (!surface.texture->create()) {
      throw Error("render", "2D texture unavailable");
    }
    for (int i = 0; i < 2; ++i) {
      surface.bindings[i].reset(rhi->newShaderResourceBindings());
      surface.bindings[i]->setBindings(
          {QRhiShaderResourceBinding::uniformBuffer(0, QRhiShaderResourceBinding::FragmentStage,
                                                    n.lights.get()),
           QRhiShaderResourceBinding::sampledTexture(1, QRhiShaderResourceBinding::FragmentStage,
                                                     surface.texture.get(), n.samplers[i].get())});
      if (!surface.bindings[i]->create()) {
        throw Error("render", "2D texture binding unavailable");
      }
    }
    tx.recordSurface(id);
    tx.batch()->uploadTexture(surface.texture.get(), image);
    n.surfaces.insert_or_assign(id, std::move(surface));
  };
  if (n.images != images) {
    tx.markImagesReloaded();
    for (auto &pipeline : n.pipelines) {
      pipeline.reset();
    }
    n.surfaces.clear();
    n.hudSize = {};
    n.images = images;
    if (images) {
      for (const auto &[id, image] : *images) {
        addSurface(id, image);
      }
    }
  }
  const auto size = target->pixelSize();
  const auto &hudWidgets = !document.hud.empty() ? document.hud : frame.hud;
  const auto hud = paintHudTyped(hudWidgets, frame, size);
  if (n.hudSize != size) {
    tx.markHudRecreated();
    for (auto &pipeline : n.pipelines) {
      pipeline.reset();
    }
    addSurface("\1hud", hud);
    n.hudSize = size;
  } else {
    tx.batch()->uploadTexture(n.surfaces.at("\1hud").texture.get(), hud);
  }
  if (!n.pipelines[0] || !n.pipelines[1]) {
    std::array<std::unique_ptr<QRhiGraphicsPipeline>, 2> nextPipelines;
    for (int i = 0; i < 2; ++i) {
      auto &pipeline = nextPipelines[i];
      pipeline.reset(rhi->newGraphicsPipeline());
      pipeline->setTopology(QRhiGraphicsPipeline::Triangles);
      pipeline->setSampleCount(target->sampleCount());
      pipeline->setShaderStages(
          {{QRhiShaderStage::Vertex, loadShader(":/game/shaders/sprite.vert.qsb")},
           {QRhiShaderStage::Fragment, loadShader(":/game/shaders/sprite.frag.qsb")}});
      QRhiVertexInputLayout layout;
      layout.setBindings({{sizeof(SpriteVertex)}});
      layout.setAttributes({{0, 0, QRhiVertexInputAttribute::Float2, 0},
                            {0, 1, QRhiVertexInputAttribute::Float2, 2 * sizeof(float)},
                            {0, 2, QRhiVertexInputAttribute::Float4, 4 * sizeof(float)},
                            {0, 3, QRhiVertexInputAttribute::Float3, 8 * sizeof(float)}});
      pipeline->setVertexInputLayout(layout);
      pipeline->setShaderResourceBindings(n.surfaces.at("\1hud").bindings[0].get());
      pipeline->setRenderPassDescriptor(target->renderPassDescriptor());
      QRhiGraphicsPipeline::TargetBlend blend;
      blend.enable = true;
      blend.srcColor = QRhiGraphicsPipeline::One;
      blend.dstColor = i ? QRhiGraphicsPipeline::One : QRhiGraphicsPipeline::OneMinusSrcAlpha;
      blend.srcAlpha = QRhiGraphicsPipeline::One;
      blend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
      pipeline->setTargetBlends({blend});
      if (!pipeline->create()) {
        throw Error("render", "2D pipeline unavailable");
      }
    }
    n.pipelines = std::move(nextPipelines);
  }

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

  n.vertexStaging.clear();
  n.batches.clear();
  struct Item {
    std::int64_t layer = 0;
    bool isBackground = false;
    std::size_t order = 0;
    std::optional<std::size_t> entityIndex;
    schema::NativeGame2dTransform transform;
    DrawQuad quad;
  };
  std::vector<Item> items;
  const auto appendItem = [&](Item item) {
    if (items.size() >= MaxQuads2D - 1) {
      throw Error("resource_limit", "2D visible item budget exceeded");
    }
    items.push_back(std::move(item));
  };

  std::map<std::string, bool> sampling;
  std::map<std::string, const schema::NativeGame2dAsset *> metadata;
  for (const auto &asset : document.assets) {
    metadata[asset.id] = &asset;
    sampling[asset.id] =
        asset.sampling.has_value() && *asset.sampling == schema::NativeGame2dAssetSampling::Linear;
  }

  const std::string &sceneId = (!frame.omittedFields_.test(2) && !frame.sceneId.empty())
                                   ? frame.sceneId
                                   : document.initialSceneId;
  const schema::NativeGame2dScene *activeScene = nullptr;
  for (const auto &scene : document.scenes) {
    if (scene.id == sceneId) {
      activeScene = &scene;
      break;
    }
  }

  std::map<std::string, std::size_t> authoredOrder;
  std::size_t order = 128;
  if (!frame.authoredOrder.empty()) {
    for (const auto &[id, ord] : frame.authoredOrder) {
      if (ord >= 0) {
        const auto value = static_cast<std::size_t>(ord);
        authoredOrder.emplace(id, value);
        order = std::max(order, value + 1);
      }
    }
  } else if (activeScene != nullptr) {
    const bool hasPrefabs = std::any_of(
        activeScene->entities.begin(), activeScene->entities.end(),
        [](const schema::NativeGame2dEntity &entity) { return entity.prefabId.has_value(); });
    if (hasPrefabs) {
      for (const auto &resolved :
           resolvePrefabsTyped(schema::NativeGameDocument{document}, sceneId)) {
        if (const auto *e2d = std::get_if<RuntimeEntity2D>(&resolved)) {
          authoredOrder.emplace(e2d->authored.id, order++);
        }
      }
    } else {
      for (const auto &entity : activeScene->entities) {
        authoredOrder.emplace(entity.id, order++);
      }
    }
  } else if (!document.scenes.empty() || !sceneId.empty()) {
    throw Error("validation_error", "Scene does not exist: " + sceneId);
  }
  for (const auto &entity : frame.entities) {
    if (!authoredOrder.contains(entity.id)) {
      authoredOrder.emplace(entity.id, order++);
    }
  }

  std::map<std::string, schema::NativeGame2dTransform> authoredWorldTransforms;
  const bool hasFrameWorldTransforms =
      !frame.omittedFields_.test(14) && !frame.worldTransforms.empty();
  const auto &worldTransforms =
      hasFrameWorldTransforms ? frame.worldTransforms : authoredWorldTransforms;
  // Open, stopped, and drag-preview editor frames contain authored local poses.
  if (!hasFrameWorldTransforms) {
    std::map<std::string, const schema::NativeFrameEntity2D *> definitions;
    for (const auto &entity : frame.entities) {
      definitions.emplace(entity.id, &entity);
    }
    for (const auto &entity : frame.entities) {
      std::vector<std::string> chain;
      std::string id = entity.id;
      while (!id.empty() && !authoredWorldTransforms.contains(id)) {
        if (chain.size() > definitions.size()) {
          throw Error("render", "2D parent cycle");
        }
        chain.push_back(id);
        const auto found = definitions.find(id);
        if (found == definitions.end()) {
          throw Error("render", "2D parent missing");
        }
        id = found->second->parentId.value_or(std::string{});
      }
      while (!chain.empty()) {
        const auto current = chain.back();
        chain.pop_back();
        const auto &definition = *definitions.at(current);
        auto local = definition.transform;
        const auto parent = definition.parentId.value_or(std::string{});
        if (!parent.empty()) {
          const auto &p = authoredWorldTransforms.at(parent);
          const double angle = p.rotation;
          const double x = local.x * p.scaleX;
          const double y = local.y * p.scaleY;
          local.x = p.x + std::cos(angle) * x - std::sin(angle) * y;
          local.y = p.y + std::sin(angle) * x + std::cos(angle) * y;
          local.rotation = angle + local.rotation;
          local.scaleX = p.scaleX * local.scaleX;
          local.scaleY = p.scaleY * local.scaleY;
        }
        authoredWorldTransforms.emplace(current, local);
      }
    }
  }

  const std::uint64_t frameTick = frame.tick > 0 ? static_cast<std::uint64_t>(frame.tick) : 0ULL;

  for (std::size_t entityIndex = 0; entityIndex < frame.entities.size(); ++entityIndex) {
    const auto &entity = frame.entities[entityIndex];
    const auto &t = worldTransforms.at(entity.id);
    const std::size_t entityOrder = authoredOrder.at(entity.id);
    if (entity.sprite.has_value()) {
      const auto &sprite = *entity.sprite;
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
      DrawQuad quad;
      quad.assetId = sprite.assetId;
      quad.frame = spriteFrame;
      quad.width = sprite.omittedFields_.test(1) ? 1.0 : sprite.width;
      quad.height = sprite.omittedFields_.test(2) ? 1.0 : sprite.height;
      quad.tint =
          sprite.tint.has_value() ? std::string_view(*sprite.tint) : std::string_view("white");
      quad.opacity = static_cast<float>(sprite.opacity.value_or(1.0));
      quad.flipX = sprite.flipX.value_or(false);
      quad.unlit = sprite.unlit.value_or(false);
      quad.additive = sprite.blend.has_value() &&
                      *sprite.blend == schema::NativeGame2dEntitySpriteBlend::Additive;
      appendItem({sprite.layer, false, entityOrder, entityIndex, t, std::move(quad)});
    }
    if (entity.tilemap.has_value()) {
      const auto &map = *entity.tilemap;
      for (const auto &tile : map.tiles) {
        auto tt = t;
        const double angle = t.rotation;
        const double x = tile.x * t.scaleX;
        const double y = tile.y * t.scaleY;
        tt.x = t.x + std::cos(angle) * x - std::sin(angle) * y;
        tt.y = t.y + std::sin(angle) * x + std::cos(angle) * y;
        const double radius = std::hypot(tile.width * t.scaleX, tile.height * t.scaleY) / 2.0;
        if (std::abs(tt.x - cx) > width / 2.0 + radius ||
            std::abs(tt.y - cy) > height / 2.0 + radius) {
          continue;
        }
        DrawQuad quad;
        quad.assetId = map.assetId;
        quad.frame = tile.frame;
        quad.width = tile.width;
        quad.height = tile.height;
        quad.unlit = false;
        appendItem({map.layer, false, entityOrder, entityIndex, tt, std::move(quad)});
      }
    }
  }

  const auto &backgrounds = (activeScene != nullptr && activeScene->backgrounds.has_value())
                                ? *activeScene->backgrounds
                                : document.backgrounds;
  const double seconds = double(frameTick) / 60.0;
  std::size_t backgroundOrder = 0;
  for (const auto &background : backgrounds) {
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
    const double x =
        background.origin.x + (1.0 - parallaxX) * cx + background.scrollRate.x * seconds;
    const double y =
        background.origin.y + (1.0 - parallaxY) * cy + background.scrollRate.y * seconds;
    const auto mode = background.mode;
    const bool rx = mode != schema::NativeGame2dSceneBackgroundsItemMode::None;
    const bool ry = mode == schema::NativeGame2dSceneBackgroundsItemMode::Repeat ||
                    mode == schema::NativeGame2dSceneBackgroundsItemMode::Mirror;
    const bool mirror = mode == schema::NativeGame2dSceneBackgroundsItemMode::Mirror;
    const double lowX = rx ? std::floor((cx - width / 2.0 - x) / bw) : 0.0;
    const double highX = rx ? std::ceil((cx + width / 2.0 - x) / bw) : 0.0;
    const double lowY = ry ? std::floor((cy - height / 2.0 - y) / bh) : 0.0;
    const double highY = ry ? std::ceil((cy + height / 2.0 - y) / bh) : 0.0;
    if (!std::isfinite(lowX) || !std::isfinite(highX) || !std::isfinite(lowY) ||
        !std::isfinite(highY) || std::abs(lowX) > 1e9 || std::abs(highX) > 1e9 ||
        std::abs(lowY) > 1e9 || std::abs(highY) > 1e9 ||
        (highX - lowX + 1.0) * (highY - lowY + 1.0) > 100000.0) {
      throw Error("resource_limit", "Background repeat budget exceeded");
    }
    const int minx = int(lowX);
    const int maxx = int(highX);
    const int miny = int(lowY);
    const int maxy = int(highY);
    std::optional<bool> bgSampling;
    if (background.sampling.has_value()) {
      bgSampling =
          (*background.sampling == schema::NativeGame2dSceneBackgroundsItemSampling::Linear);
    }
    for (int iy = miny; iy <= maxy; ++iy) {
      for (int ix = minx; ix <= maxx; ++ix) {
        schema::NativeGame2dTransform bgTransform;
        bgTransform.x = x + ix * bw;
        bgTransform.y = y + iy * bh;
        DrawQuad quad;
        quad.assetId = background.assetId;
        quad.frame = background.frame;
        quad.width = bw;
        quad.height = bh;
        quad.background = true;
        quad.unlit = true;
        quad.flipX = mirror && (ix % 2 != 0);
        quad.flipY = mirror && (iy % 2 != 0);
        quad.linearSampling = bgSampling;
        appendItem(
            {background.layer, true, backgroundOrder, std::nullopt, bgTransform, std::move(quad)});
      }
    }
    ++backgroundOrder;
  }

  std::stable_sort(items.begin(), items.end(), [](const Item &a, const Item &b) {
    if (a.layer != b.layer) {
      return a.layer < b.layer;
    }
    if (a.isBackground != b.isBackground) {
      return a.isBackground;
    }
    return a.order < b.order;
  });

  std::vector<bool> renderedEntities(frame.entities.size(), false);
  const auto correction = rhi->clipSpaceCorrMatrix();
  const auto emitQuad = [&](const schema::NativeGame2dTransform &t, const DrawQuad &quad,
                            std::optional<std::size_t> entityIndex = std::nullopt,
                            bool hudQuad = false) {
    const std::string id = hudQuad ? std::string("\1hud") : std::string(quad.assetId);
    if (!n.surfaces.contains(id)) {
      throw Error("asset", "2D image not prepared: " + id);
    }
    const auto imageSize = hudQuad ? size : images->at(id).size();
    const double fx = quad.frame.has_value() ? double(quad.frame->x) : 0.0;
    const double fy = quad.frame.has_value() ? double(quad.frame->y) : 0.0;
    const double fw =
        quad.frame.has_value() ? double(quad.frame->width) : double(imageSize.width());
    const double fh =
        quad.frame.has_value() ? double(quad.frame->height) : double(imageSize.height());
    if (fx < 0 || fy < 0 || fw <= 0 || fh <= 0 || fx + fw > imageSize.width() ||
        fy + fh > imageSize.height()) {
      throw Error("asset", "Sprite atlas frame outside image: " + id);
    }
    double sx = t.scaleX * quad.width;
    double sy = t.scaleY * quad.height;
    const double angle = t.rotation;
    double x = t.x;
    double y = t.y;
    if (!hudQuad && !quad.background) {
      if (const auto found = metadata.find(id); found != metadata.end()) {
        const auto &asset = *found->second;
        const double pivotX = (asset.pivot.has_value() && !asset.pivot->omittedFields_.test(0))
                                  ? asset.pivot->x
                                  : 0.5;
        const double pivotY = (asset.pivot.has_value() && !asset.pivot->omittedFields_.test(1))
                                  ? asset.pivot->y
                                  : 0.5;
        const bool framed = quad.frame.has_value();
        const double sourceWidth =
            framed ? fw
                   : ((asset.trim.has_value() && !asset.trim->omittedFields_.test(0))
                          ? double(asset.trim->sourceWidth)
                          : double(imageSize.width()));
        const double sourceHeight =
            framed ? fh
                   : ((asset.trim.has_value() && !asset.trim->omittedFields_.test(1))
                          ? double(asset.trim->sourceHeight)
                          : double(imageSize.height()));
        const double cropX = framed
                                 ? 0.0
                                 : ((asset.trim.has_value() && !asset.trim->omittedFields_.test(2))
                                        ? double(asset.trim->x)
                                        : 0.0);
        const double cropY = framed
                                 ? 0.0
                                 : ((asset.trim.has_value() && !asset.trim->omittedFields_.test(3))
                                        ? double(asset.trim->y)
                                        : 0.0);
        const double ox = ((cropX + fw / 2.0) / sourceWidth - pivotX) * sx;
        const double oy = (pivotY - (cropY + fh / 2.0) / sourceHeight) * sy;
        x += std::cos(angle) * ox - std::sin(angle) * oy;
        y += std::sin(angle) * ox + std::cos(angle) * oy;
        sx *= fw / sourceWidth;
        sy *= fh / sourceHeight;
      }
    }
    const double radius = std::hypot(sx, sy) / 2.0;
    if (!hudQuad &&
        (std::abs(x - cx) > width / 2.0 + radius || std::abs(y - cy) > height / 2.0 + radius)) {
      return;
    }
    const std::size_t quadCountSoFar = n.vertexStaging.size() / 4;
    if (quadCountSoFar + 1 > MaxQuads2D) {
      throw Error("resource_limit", "2D vertex budget exceeded");
    }
    if (entityIndex.has_value()) {
      renderedEntities[*entityIndex] = true;
    }
    const auto tint = parseColor(quad.tint);
    const float opacity = quad.opacity * static_cast<float>(tint.alphaF());
    const auto quadIndex = static_cast<std::uint32_t>(quadCountSoFar);
    // Emit 4 unique corners per quad (TL, BL, BR, TR); shared index buffer
    // expands each quad to 2 CCW triangles (0, 1, 2) and (0, 2, 3).
    constexpr std::array<std::array<float, 2>, 4> corners = {
        {{-.5F, .5F}, {-.5F, -.5F}, {.5F, -.5F}, {.5F, .5F}}};
    for (const auto &p : corners) {
      const double wx = x + std::cos(angle) * p[0] * sx - std::sin(angle) * p[1] * sy;
      const double wy = y + std::sin(angle) * p[0] * sx + std::cos(angle) * p[1] * sy;
      const auto clip =
          correction.map(QVector3D(hudQuad ? p[0] * 2.0F : float((wx - cx) * 2.0 / width),
                                   hudQuad ? p[1] * 2.0F : float((wy - cy) * 2.0 / height), 0.0F));
      const float u = p[0] + .5F;
      const float v = .5F - p[1];
      n.vertexStaging.push_back(
          {clip.x(), clip.y(), float((fx + (quad.flipX ? 1.0F - u : u) * fw) / imageSize.width()),
           float((fy + (quad.flipY ? 1.0F - v : v) * fh) / imageSize.height()), float(tint.redF()),
           float(tint.greenF()), float(tint.blueF()), opacity, float(wx), float(wy),
           quad.unlit ? 1.0F : 0.0F});
    }
    const bool assetLinear = [&]() {
      const auto found = sampling.find(id);
      return found != sampling.end() && found->second;
    }();
    const bool linear = hudQuad || quad.linearSampling.value_or(assetLinear);
    // Merge contiguous sorted non-background quads sharing identical pipeline
    // and sampling state; preserve per-tile background batches to honor the
    // tiled-background draw contract.
    const bool batchable = !quad.background && !hudQuad;
    if (batchable && !n.batches.empty()) {
      auto &prev = n.batches.back();
      if (prev.batchable && prev.asset == id && prev.linear == linear &&
          prev.additive == quad.additive && prev.unlit == quad.unlit &&
          prev.firstQuad + prev.quadCount == quadIndex) {
        ++prev.quadCount;
        return;
      }
    }
    n.batches.push_back({quadIndex, 1, id, linear, quad.additive, quad.unlit, batchable});
  };

  for (const auto &item : items) {
    emitQuad(item.transform, item.quad, item.entityIndex);
  }

  if (overlay_.mask != OverlayNone) {
    static const std::string kOverlaySurfaceId = "\1overlay";
    if (!n.surfaces.contains(kOverlaySurfaceId)) {
      QImage white(1, 1, QImage::Format_RGBA8888_Premultiplied);
      white.fill(Qt::white);
      addSurface(kOverlaySurfaceId, white);
    }

    const double pixelWorld =
        std::max(width / std::max(1, size.width()), height / std::max(1, size.height()));
    const double thinLine = pixelWorld * 1.25;
    const double mediumLine = pixelWorld * 1.75;
    const double boldLine = pixelWorld * 2.5;

    const auto emitOverlaySegment = [&](double x0, double y0, double x1, double y1,
                                        double thickness, float r, float g, float b, float a) {
      const double dx = x1 - x0;
      const double dy = y1 - y0;
      const double len = std::hypot(dx, dy);
      if (!std::isfinite(len) || len <= 1e-6) {
        return;
      }
      const double mx = (x0 + x1) * 0.5;
      const double my = (y0 + y1) * 0.5;
      const double rad = std::hypot(len, thickness) * 0.5;
      if (std::abs(mx - cx) > width * 0.5 + rad || std::abs(my - cy) > height * 0.5 + rad) {
        return;
      }
      const std::size_t quadCountSoFar = n.vertexStaging.size() / 4;
      if (quadCountSoFar + 2 > MaxQuads2D) {
        return;
      }
      const double angle = std::atan2(dy, dx);
      const double ca = std::cos(angle);
      const double sa = std::sin(angle);
      const auto quadIndex = static_cast<std::uint32_t>(quadCountSoFar);
      constexpr std::array<std::array<float, 2>, 4> corners = {
          {{-.5F, .5F}, {-.5F, -.5F}, {.5F, -.5F}, {.5F, .5F}}};
      for (const auto &p : corners) {
        const double lx = double(p[0]) * len;
        const double ly = double(p[1]) * thickness;
        const double wx = mx + ca * lx - sa * ly;
        const double wy = my + sa * lx + ca * ly;
        const auto clip = correction.map(
            QVector3D(float((wx - cx) * 2.0 / width), float((wy - cy) * 2.0 / height), 0.0F));
        n.vertexStaging.push_back(
            {clip.x(), clip.y(), 0.5F, 0.5F, r, g, b, a, float(wx), float(wy), 1.0F});
      }
      if (!n.batches.empty()) {
        auto &prev = n.batches.back();
        if (prev.batchable && prev.asset == kOverlaySurfaceId && !prev.linear && !prev.additive &&
            prev.unlit && prev.firstQuad + prev.quadCount == quadIndex) {
          ++prev.quadCount;
          return;
        }
      }
      n.batches.push_back({quadIndex, 1, kOverlaySurfaceId, false, false, true, true});
    };

    const auto emitOverlayRect = [&](double rx, double ry, double rw, double rh, double rot,
                                     double thickness, float r, float g, float b, float a) {
      const double hx = std::max(pixelWorld * 4.0, std::abs(rw) * 0.5);
      const double hy = std::max(pixelWorld * 4.0, std::abs(rh) * 0.5);
      const double ca = std::cos(rot);
      const double sa = std::sin(rot);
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

    const auto emitOverlayCircle = [&](double ox, double oy, double radius, int segments,
                                       double thickness, float r, float g, float b, float a) {
      if (segments < 3 || radius <= 0.0) {
        return;
      }
      const double step = 2.0 * std::numbers::pi / double(segments);
      double px = ox + radius;
      double py = oy;
      for (int i = 1; i <= segments; ++i) {
        const double ang = step * double(i);
        const double nx = ox + std::cos(ang) * radius;
        const double ny = oy + std::sin(ang) * radius;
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
      const double minX = cx - width * 0.5;
      const double maxX = cx + width * 0.5;
      const double minY = cy - height * 0.5;
      const double maxY = cy + height * 0.5;
      const long long ixStart = static_cast<long long>(std::floor(minX / step));
      const long long ixEnd = static_cast<long long>(std::ceil(maxX / step));
      const long long iyStart = static_cast<long long>(std::floor(minY / step));
      const long long iyEnd = static_cast<long long>(std::ceil(maxY / step));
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
      // Origin X (red) and Y (green) axes.
      emitOverlaySegment(minX, 0.0, maxX, 0.0, mediumLine, 0.88F, 0.32F, 0.32F, 0.62F);
      emitOverlaySegment(0.0, minY, 0.0, maxY, mediumLine, 0.32F, 0.77F, 0.42F, 0.62F);
    }

    if ((overlay_.mask & OverlayColliders) != 0U) {
      for (const auto &entity : frame.entities) {
        if (!entity.collider2d.has_value()) {
          continue;
        }
        const auto &col = *entity.collider2d;
        const auto &t = worldTransforms.at(entity.id);
        const float r = col.sensor ? 0.24F : 0.28F;
        const float g = col.sensor ? 0.84F : 0.86F;
        const float b = col.sensor ? 0.76F : 0.48F;
        emitOverlayRect(t.x, t.y, col.width * t.scaleX, col.height * t.scaleY, t.rotation,
                        mediumLine, r, g, b, 0.90F);
      }
    }

    if ((overlay_.mask & OverlayLights) != 0U) {
      const schema::NativeGame2dSceneLighting *overlayLighting = nullptr;
      if (activeScene != nullptr && activeScene->lighting.has_value()) {
        overlayLighting = &*activeScene->lighting;
      } else if (document.lighting.has_value()) {
        overlayLighting = &*document.lighting;
      }
      const double cross = pixelWorld * 6.0;
      if (overlayLighting != nullptr) {
        for (const auto &p : overlayLighting->points) {
          emitOverlayCircle(p.x, p.y, std::max(0.1, p.radius), 24, mediumLine, 0.98F, 0.80F, 0.28F,
                            0.65F);
          emitOverlaySegment(p.x - cross, p.y, p.x + cross, p.y, mediumLine, 0.98F, 0.80F, 0.28F,
                             0.95F);
          emitOverlaySegment(p.x, p.y - cross, p.x, p.y + cross, mediumLine, 0.98F, 0.80F, 0.28F,
                             0.95F);
        }
      }
      for (const auto &entity : frame.entities) {
        if (!entity.light2d.has_value()) {
          continue;
        }
        const auto &l = *entity.light2d;
        const auto &t = worldTransforms.at(entity.id);
        const double ox = (l.offset.has_value() ? l.offset->x : 0.0) * t.scaleX;
        const double oy = (l.offset.has_value() ? l.offset->y : 0.0) * t.scaleY;
        const double px = t.x + std::cos(t.rotation) * ox - std::sin(t.rotation) * oy;
        const double py = t.y + std::sin(t.rotation) * ox + std::cos(t.rotation) * oy;
        emitOverlayCircle(px, py, std::max(0.1, l.radius), 24, mediumLine, 0.98F, 0.80F, 0.28F,
                          0.72F);
        emitOverlaySegment(px - cross, py, px + cross, py, mediumLine, 0.98F, 0.80F, 0.28F, 0.95F);
        emitOverlaySegment(px, py - cross, px, py + cross, mediumLine, 0.98F, 0.80F, 0.28F, 0.95F);
      }
    }

    if ((overlay_.mask & OverlayCameras) != 0U) {
      const double cross = pixelWorld * 6.0;
      for (const auto &entity : frame.entities) {
        if (!entity.camera2d.has_value()) {
          continue;
        }
        const auto &cam = *entity.camera2d;
        const auto &t = worldTransforms.at(entity.id);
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
      for (const auto &entity : frame.entities) {
        if (entity.id != overlay_.selectedEntityId) {
          continue;
        }
        const auto &t = worldTransforms.at(entity.id);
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
            emitOverlayCircle(t.x, t.y, armLen * 0.85, 24, boldLine, hovered ? 0.961F : 0.310F,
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

  DrawQuad hudQuad;
  hudQuad.unlit = true;
  emitQuad(schema::NativeGame2dTransform{}, hudQuad, std::nullopt, true);

  std::array<float, 260> lighting{};
  const schema::NativeGame2dSceneLighting *sceneLighting = nullptr;
  if (activeScene != nullptr && activeScene->lighting.has_value()) {
    sceneLighting = &*activeScene->lighting;
  } else if (document.lighting.has_value()) {
    sceneLighting = &*document.lighting;
  }
  QColor ambientColor(QStringLiteral("white"));
  float ambientIntensity = 1.0F;
  if (sceneLighting != nullptr && !sceneLighting->omittedFields_.test(0)) {
    const auto &ambient = sceneLighting->ambient;
    if (!ambient.omittedFields_.test(0) && !ambient.color.empty()) {
      ambientColor = parseColor(ambient.color);
    }
    if (!ambient.omittedFields_.test(1)) {
      ambientIntensity = static_cast<float>(ambient.intensity);
    }
  }
  lighting[0] = static_cast<float>(ambientColor.redF()) * ambientIntensity;
  lighting[1] = static_cast<float>(ambientColor.greenF()) * ambientIntensity;
  lighting[2] = static_cast<float>(ambientColor.blueF()) * ambientIntensity;

  std::vector<PointLight2D> points;
  if (sceneLighting != nullptr) {
    points.reserve(sceneLighting->points.size());
    for (const auto &p : sceneLighting->points) {
      const auto c = parseColor(p.color);
      const float falloff = p.omittedFields_.test(5) ? 1.0F : static_cast<float>(p.falloff);
      points.push_back({static_cast<float>(p.x), static_cast<float>(p.y),
                        static_cast<float>(p.radius), falloff, static_cast<float>(c.redF()),
                        static_cast<float>(c.greenF()), static_cast<float>(c.blueF()),
                        static_cast<float>(p.intensity)});
    }
  }
  std::vector<std::pair<double, PointLight2D>> entityLights;
  for (const auto &entity : frame.entities) {
    if (!entity.light2d.has_value()) {
      continue;
    }
    const auto &l = *entity.light2d;
    const auto &t = worldTransforms.at(entity.id);
    const double angle = t.rotation;
    const double ox = (l.offset.has_value() ? l.offset->x : 0.0) * t.scaleX;
    const double oy = (l.offset.has_value() ? l.offset->y : 0.0) * t.scaleY;
    const double px = t.x + std::cos(angle) * ox - std::sin(angle) * oy;
    const double py = t.y + std::sin(angle) * ox + std::cos(angle) * oy;
    const auto c = parseColor(l.color);
    const float falloff = l.omittedFields_.test(3) ? 1.0F : static_cast<float>(l.falloff);
    entityLights.emplace_back(
        std::hypot(px - cx, py - cy),
        PointLight2D{static_cast<float>(px), static_cast<float>(py), static_cast<float>(l.radius),
                     falloff, static_cast<float>(c.redF()), static_cast<float>(c.greenF()),
                     static_cast<float>(c.blueF()), static_cast<float>(l.intensity)});
  }
  std::stable_sort(entityLights.begin(), entityLights.end(),
                   [](const auto &a, const auto &b) { return a.first < b.first; });
  for (const auto &[distance, point] : entityLights) {
    (void)distance;
    if (points.size() >= 32) {
      break;
    }
    points.push_back(point);
  }
  if (points.size() > 32) {
    throw Error("resource_limit", "2D point light budget exceeded");
  }
  lighting[3] = static_cast<float>(points.size());
  for (std::size_t i = 0; i < points.size(); ++i) {
    const auto &p = points[i];
    const auto o = 4 + i * 8;
    lighting[o] = p.x;
    lighting[o + 1] = p.y;
    lighting[o + 2] = p.radius;
    lighting[o + 3] = p.falloff;
    lighting[o + 4] = p.r;
    lighting[o + 5] = p.g;
    lighting[o + 6] = p.b;
    lighting[o + 7] = p.intensity;
  }

  const std::size_t neededQuads = n.vertexStaging.size() / 4;
  std::unique_ptr<QRhiBuffer> pendingVertices;
  std::unique_ptr<QRhiBuffer> pendingIndices;
  std::size_t pendingQuadCapacity = n.quadCapacity;
  if (neededQuads > n.quadCapacity) {
    std::size_t newCapacity = std::max<std::size_t>(InitialQuadCapacity2D, n.quadCapacity);
    while (newCapacity < neededQuads) {
      newCapacity = std::min<std::size_t>(MaxQuads2D, newCapacity * 2);
    }
    pendingVertices.reset(
        rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::VertexBuffer,
                       static_cast<quint32>(newCapacity * 4 * sizeof(SpriteVertex))));
    pendingIndices.reset(
        rhi->newBuffer(QRhiBuffer::Dynamic, QRhiBuffer::IndexBuffer,
                       static_cast<quint32>(newCapacity * 6 * sizeof(std::uint32_t))));
    if (!pendingVertices->create() || !pendingIndices->create()) {
      throw Error("render", "2D buffers unavailable");
    }
    n.indexStaging.resize(newCapacity * 6);
    for (std::size_t q = 0; q < newCapacity; ++q) {
      const auto base = static_cast<std::uint32_t>(q * 4);
      const std::size_t o = q * 6;
      n.indexStaging[o + 0] = base + 0;
      n.indexStaging[o + 1] = base + 1;
      n.indexStaging[o + 2] = base + 2;
      n.indexStaging[o + 3] = base + 0;
      n.indexStaging[o + 4] = base + 2;
      n.indexStaging[o + 5] = base + 3;
    }
    tx.batch()->updateDynamicBuffer(
        pendingIndices.get(), 0,
        static_cast<quint32>(n.indexStaging.size() * sizeof(std::uint32_t)), n.indexStaging.data());
    pendingQuadCapacity = newCapacity;
  }

  QRhiBuffer *activeVertices = pendingVertices ? pendingVertices.get() : n.vertices.get();
  tx.batch()->updateDynamicBuffer(n.lights.get(), 0, sizeof(lighting), lighting.data());
  if (!n.vertexStaging.empty()) {
    tx.batch()->updateDynamicBuffer(
        activeVertices, 0, static_cast<quint32>(n.vertexStaging.size() * sizeof(SpriteVertex)),
        n.vertexStaging.data());
  }
  cb->beginPass(target, QColor(18, 22, 30), {1, 0}, tx.takeBatch());
  if (pendingVertices) {
    n.vertices = std::move(pendingVertices);
    n.indices = std::move(pendingIndices);
    n.quadCapacity = pendingQuadCapacity;
  }
  const QRhiCommandBuffer::VertexInput input(n.vertices.get(), 0);
  QRhiGraphicsPipeline *boundPipeline = nullptr;
  QRhiShaderResourceBindings *boundSrb = nullptr;
  bool vertexInputBound = false;
  for (const auto &batch : n.batches) {
    auto *pipeline = n.pipelines[batch.additive ? 1 : 0].get();
    auto *srb = n.surfaces.at(batch.asset).bindings[batch.linear ? 1 : 0].get();
    if (pipeline != boundPipeline) {
      cb->setGraphicsPipeline(pipeline);
      cb->setViewport({0, 0, float(size.width()), float(size.height())});
      boundPipeline = pipeline;
      boundSrb = nullptr;
      vertexInputBound = false;
    }
    if (srb != boundSrb) {
      cb->setShaderResources(srb);
      boundSrb = srb;
    }
    if (!vertexInputBound) {
      cb->setVertexInput(0, 1, &input, n.indices.get(), 0, QRhiCommandBuffer::IndexUInt32);
      vertexInputBound = true;
    }
    cb->drawIndexed(batch.quadCount * 6U, 1, batch.firstQuad * 6U);
  }
  cb->endPass();

  RenderReport report;
  report.dimension = "2d";
  report.tick = frameTick;
  report.drawCalls = n.batches.size();
  report.entitiesRendered =
      static_cast<std::size_t>(std::count(renderedEntities.begin(), renderedEntities.end(), true));
  report.vertices = neededQuads * 6;
  report.pointLights = points.size();
  report.preparedImages = images ? images->size() : std::size_t{0};
  return report;
}
} // namespace nodetool::game
