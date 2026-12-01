#include "Scene2D.h"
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

void decodePreparedImage(
    PreparedAssets &assets, const std::string &id,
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
  if (!size.isValid() || pixels > 16'777'216 || size.width() > 8192 ||
      size.height() > 8192 ||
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
  result.emplace(
      id, image.convertToFormat(QImage::Format_RGBA8888_Premultiplied));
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
  QColor result(
      QString::fromUtf8(value.data(), static_cast<qsizetype>(value.size())));
  return result.isValid() ? result : QColor(fallback);
}

QString formatHudText(QString text, const schema::NativeFrame2D &frame) {
  const auto tick =
      static_cast<qulonglong>(std::max<std::int64_t>(0, frame.tick));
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
  const auto drawWidget = [&](bool isButton,
                              const std::array<double, 4> &bounds,
                              const std::string &text) {
    const QRectF rect(bounds[0] * size.width(), bounds[1] * size.height(),
                      bounds[2] * size.width(), bounds[3] * size.height());
    if (isButton) {
      painter.setPen(QColor(155, 163, 178));
      painter.setBrush(QColor(40, 46, 58, 240));
      painter.drawRoundedRect(rect, 4, 4);
    }
    painter.setPen(QColor(244, 246, 250));
    painter.drawText(rect.adjusted(8, 0, -8, 0),
                     Qt::AlignVCenter | Qt::AlignLeft,
                     formatHudText(QString::fromStdString(text), frame));
  };
  for (const auto &widget : widgets) {
    if (const auto *button =
            std::get_if<schema::NativeGameHudWidgetButton>(&widget)) {
      drawWidget(true, button->bounds, button->text);
    } else if (const auto *text =
                   std::get_if<schema::NativeGameHudWidgetText>(&widget)) {
      drawWidget(false, text->bounds, text->text);
    }
  }
  return image;
}
} // namespace

RenderImages prepareImagesTyped(
    PreparedAssets &assets,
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

RenderImages prepareImagesTyped(
    PreparedAssets &assets,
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
};

Scene2D::Scene2D() : state_(std::make_unique<State>()) {}
Scene2D::~Scene2D() = default;

RenderReport Scene2D::renderTyped(
    QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *target,
    const schema::NativeGame2dDocument &document,
    const schema::NativeFrame2D &frame,
    const std::shared_ptr<const RenderImages> &images) {
  auto &s = *state_;
  if (s.rhi != rhi || s.samples != target->sampleCount()) {
    state_ = std::make_unique<State>();
    auto &n = *state_;
    n.rhi = rhi;
    n.samples = target->sampleCount();
    n.lights.reset(rhi->newBuffer(QRhiBuffer::Dynamic,
                                  QRhiBuffer::UniformBuffer,
                                  65 * 4 * sizeof(float)));
    if (!n.lights->create()) {
      throw Error("render", "2D buffers unavailable");
    }
    for (int i = 0; i < 2; ++i) {
      n.samplers[i].reset(rhi->newSampler(
          i ? QRhiSampler::Linear : QRhiSampler::Nearest,
          i ? QRhiSampler::Linear : QRhiSampler::Nearest, QRhiSampler::None,
          QRhiSampler::ClampToEdge, QRhiSampler::ClampToEdge));
      if (!n.samplers[i]->create()) {
        throw Error("render", "2D sampler unavailable");
      }
    }
  }
  auto &n = *state_;
  auto *update = rhi->nextResourceUpdateBatch();
  const auto addSurface = [&](const std::string &id, const QImage &image) {
    State::Surface surface;
    surface.texture.reset(rhi->newTexture(QRhiTexture::RGBA8, image.size()));
    if (!surface.texture->create()) {
      throw Error("render", "2D texture unavailable");
    }
    for (int i = 0; i < 2; ++i) {
      surface.bindings[i].reset(rhi->newShaderResourceBindings());
      surface.bindings[i]->setBindings(
          {QRhiShaderResourceBinding::uniformBuffer(
               0, QRhiShaderResourceBinding::FragmentStage, n.lights.get()),
           QRhiShaderResourceBinding::sampledTexture(
               1, QRhiShaderResourceBinding::FragmentStage,
               surface.texture.get(), n.samplers[i].get())});
      if (!surface.bindings[i]->create()) {
        throw Error("render", "2D texture binding unavailable");
      }
    }
    update->uploadTexture(surface.texture.get(), image);
    n.surfaces.insert_or_assign(id, std::move(surface));
  };
  if (n.images != images) {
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
    for (auto &pipeline : n.pipelines) {
      pipeline.reset();
    }
    addSurface("\1hud", hud);
    n.hudSize = size;
  } else {
    update->uploadTexture(n.surfaces.at("\1hud").texture.get(), hud);
  }
  if (!n.pipelines[0]) {
    for (int i = 0; i < 2; ++i) {
      auto &pipeline = n.pipelines[i];
      pipeline.reset(rhi->newGraphicsPipeline());
      pipeline->setTopology(QRhiGraphicsPipeline::Triangles);
      pipeline->setSampleCount(target->sampleCount());
      pipeline->setShaderStages(
          {{QRhiShaderStage::Vertex,
            loadShader(":/game/shaders/sprite.vert.qsb")},
           {QRhiShaderStage::Fragment,
            loadShader(":/game/shaders/sprite.frag.qsb")}});
      QRhiVertexInputLayout layout;
      layout.setBindings({{sizeof(SpriteVertex)}});
      layout.setAttributes(
          {{0, 0, QRhiVertexInputAttribute::Float2, 0},
           {0, 1, QRhiVertexInputAttribute::Float2, 2 * sizeof(float)},
           {0, 2, QRhiVertexInputAttribute::Float4, 4 * sizeof(float)},
           {0, 3, QRhiVertexInputAttribute::Float3, 8 * sizeof(float)}});
      pipeline->setVertexInputLayout(layout);
      pipeline->setShaderResourceBindings(
          n.surfaces.at("\1hud").bindings[0].get());
      pipeline->setRenderPassDescriptor(target->renderPassDescriptor());
      QRhiGraphicsPipeline::TargetBlend blend;
      blend.enable = true;
      blend.srcColor = QRhiGraphicsPipeline::One;
      blend.dstColor = i ? QRhiGraphicsPipeline::One
                         : QRhiGraphicsPipeline::OneMinusSrcAlpha;
      blend.srcAlpha = QRhiGraphicsPipeline::One;
      blend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
      pipeline->setTargetBlends({blend});
      if (!pipeline->create()) {
        throw Error("render", "2D pipeline unavailable");
      }
    }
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
        asset.sampling.has_value() &&
        *asset.sampling == schema::NativeGame2dAssetSampling::Linear;
  }

  const std::string &sceneId =
      (!frame.omittedFields_.test(2) && !frame.sceneId.empty())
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
        [](const schema::NativeGame2dEntity &entity) {
          return entity.prefabId.has_value();
        });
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

  const std::uint64_t frameTick =
      frame.tick > 0 ? static_cast<std::uint64_t>(frame.tick) : 0ULL;

  for (std::size_t entityIndex = 0; entityIndex < frame.entities.size();
       ++entityIndex) {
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
        index = animator.loop
                    ? index % animator.frames.size()
                    : std::min<std::uint64_t>(index, animator.frames.size() - 1);
        spriteFrame = animator.frames.at(index);
      }
      DrawQuad quad;
      quad.assetId = sprite.assetId;
      quad.frame = spriteFrame;
      quad.width = sprite.omittedFields_.test(1) ? 1.0 : sprite.width;
      quad.height = sprite.omittedFields_.test(2) ? 1.0 : sprite.height;
      quad.tint = sprite.tint.has_value() ? std::string_view(*sprite.tint)
                                          : std::string_view("white");
      quad.opacity = static_cast<float>(sprite.opacity.value_or(1.0));
      quad.flipX = sprite.flipX.value_or(false);
      quad.unlit = sprite.unlit.value_or(false);
      quad.additive =
          sprite.blend.has_value() &&
          *sprite.blend == schema::NativeGame2dEntitySpriteBlend::Additive;
      appendItem(
          {sprite.layer, false, entityOrder, entityIndex, t, std::move(quad)});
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
        const double radius =
            std::hypot(tile.width * t.scaleX, tile.height * t.scaleY) / 2.0;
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
        appendItem(
            {map.layer, false, entityOrder, entityIndex, tt, std::move(quad)});
      }
    }
  }

  const auto &backgrounds =
      (activeScene != nullptr && activeScene->backgrounds.has_value())
          ? *activeScene->backgrounds
          : document.backgrounds;
  const double seconds = double(frameTick) / 60.0;
  std::size_t backgroundOrder = 0;
  for (const auto &background : backgrounds) {
    const double bw = background.width;
    const double bh = background.height;
    const double parallaxX =
        (background.omittedFields_.test(6) ||
         background.parallax.omittedFields_.test(0))
            ? 1.0
            : background.parallax.x;
    const double parallaxY =
        (background.omittedFields_.test(6) ||
         background.parallax.omittedFields_.test(1))
            ? 1.0
            : background.parallax.y;
    const double x = background.origin.x + (1.0 - parallaxX) * cx +
                     background.scrollRate.x * seconds;
    const double y = background.origin.y + (1.0 - parallaxY) * cy +
                     background.scrollRate.y * seconds;
    const auto mode = background.mode;
    const bool rx = mode != schema::NativeGame2dSceneBackgroundsItemMode::None;
    const bool ry =
        mode == schema::NativeGame2dSceneBackgroundsItemMode::Repeat ||
        mode == schema::NativeGame2dSceneBackgroundsItemMode::Mirror;
    const bool mirror =
        mode == schema::NativeGame2dSceneBackgroundsItemMode::Mirror;
    const double lowX = rx ? std::floor((cx - width / 2.0 - x) / bw) : 0.0;
    const double highX = rx ? std::ceil((cx + width / 2.0 - x) / bw) : 0.0;
    const double lowY = ry ? std::floor((cy - height / 2.0 - y) / bh) : 0.0;
    const double highY = ry ? std::ceil((cy + height / 2.0 - y) / bh) : 0.0;
    if (!std::isfinite(lowX) || !std::isfinite(highX) || !std::isfinite(lowY) ||
        !std::isfinite(highY) || std::abs(lowX) > 1e9 ||
        std::abs(highX) > 1e9 || std::abs(lowY) > 1e9 ||
        std::abs(highY) > 1e9 ||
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
          (*background.sampling ==
           schema::NativeGame2dSceneBackgroundsItemSampling::Linear);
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
        appendItem({background.layer, true, backgroundOrder, std::nullopt,
                    bgTransform, std::move(quad)});
      }
    }
    ++backgroundOrder;
  }

  std::stable_sort(items.begin(), items.end(),
                   [](const Item &a, const Item &b) {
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
  const auto emitQuad = [&](const schema::NativeGame2dTransform &t,
                            const DrawQuad &quad,
                            std::optional<std::size_t> entityIndex =
                                std::nullopt,
                            bool hudQuad = false) {
    const std::string id =
        hudQuad ? std::string("\1hud") : std::string(quad.assetId);
    if (!n.surfaces.contains(id)) {
      throw Error("asset", "2D image not prepared: " + id);
    }
    const auto imageSize = hudQuad ? size : images->at(id).size();
    const double fx = quad.frame.has_value() ? double(quad.frame->x) : 0.0;
    const double fy = quad.frame.has_value() ? double(quad.frame->y) : 0.0;
    const double fw = quad.frame.has_value() ? double(quad.frame->width)
                                             : double(imageSize.width());
    const double fh = quad.frame.has_value() ? double(quad.frame->height)
                                             : double(imageSize.height());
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
        const double pivotX =
            (asset.pivot.has_value() && !asset.pivot->omittedFields_.test(0))
                ? asset.pivot->x
                : 0.5;
        const double pivotY =
            (asset.pivot.has_value() && !asset.pivot->omittedFields_.test(1))
                ? asset.pivot->y
                : 0.5;
        const bool framed = quad.frame.has_value();
        const double sourceWidth =
            framed ? fw
                   : ((asset.trim.has_value() &&
                       !asset.trim->omittedFields_.test(0))
                          ? double(asset.trim->sourceWidth)
                          : double(imageSize.width()));
        const double sourceHeight =
            framed ? fh
                   : ((asset.trim.has_value() &&
                       !asset.trim->omittedFields_.test(1))
                          ? double(asset.trim->sourceHeight)
                          : double(imageSize.height()));
        const double cropX = framed ? 0.0
                                    : ((asset.trim.has_value() &&
                                        !asset.trim->omittedFields_.test(2))
                                           ? double(asset.trim->x)
                                           : 0.0);
        const double cropY = framed ? 0.0
                                    : ((asset.trim.has_value() &&
                                        !asset.trim->omittedFields_.test(3))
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
    if (!hudQuad && (std::abs(x - cx) > width / 2.0 + radius ||
                     std::abs(y - cy) > height / 2.0 + radius)) {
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
      const double wx =
          x + std::cos(angle) * p[0] * sx - std::sin(angle) * p[1] * sy;
      const double wy =
          y + std::sin(angle) * p[0] * sx + std::cos(angle) * p[1] * sy;
      const auto clip = correction.map(
          QVector3D(hudQuad ? p[0] * 2.0F : float((wx - cx) * 2.0 / width),
                    hudQuad ? p[1] * 2.0F : float((wy - cy) * 2.0 / height),
                    0.0F));
      const float u = p[0] + .5F;
      const float v = .5F - p[1];
      n.vertexStaging.push_back(
          {clip.x(), clip.y(),
           float((fx + (quad.flipX ? 1.0F - u : u) * fw) / imageSize.width()),
           float((fy + (quad.flipY ? 1.0F - v : v) * fh) / imageSize.height()),
           float(tint.redF()), float(tint.greenF()), float(tint.blueF()),
           opacity, float(wx), float(wy), quad.unlit ? 1.0F : 0.0F});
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
    n.batches.push_back(
        {quadIndex, 1, id, linear, quad.additive, quad.unlit, batchable});
  };

  for (const auto &item : items) {
    emitQuad(item.transform, item.quad, item.entityIndex);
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
      const float falloff =
          p.omittedFields_.test(5) ? 1.0F : static_cast<float>(p.falloff);
      points.push_back({static_cast<float>(p.x), static_cast<float>(p.y),
                        static_cast<float>(p.radius), falloff,
                        static_cast<float>(c.redF()),
                        static_cast<float>(c.greenF()),
                        static_cast<float>(c.blueF()),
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
    const float falloff =
        l.omittedFields_.test(3) ? 1.0F : static_cast<float>(l.falloff);
    entityLights.emplace_back(
        std::hypot(px - cx, py - cy),
        PointLight2D{static_cast<float>(px), static_cast<float>(py),
                     static_cast<float>(l.radius), falloff,
                     static_cast<float>(c.redF()),
                     static_cast<float>(c.greenF()),
                     static_cast<float>(c.blueF()),
                     static_cast<float>(l.intensity)});
  }
  std::stable_sort(
      entityLights.begin(), entityLights.end(),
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
  if (neededQuads > n.quadCapacity) {
    std::size_t newCapacity =
        std::max<std::size_t>(InitialQuadCapacity2D, n.quadCapacity);
    while (newCapacity < neededQuads) {
      newCapacity = std::min<std::size_t>(MaxQuads2D, newCapacity * 2);
    }
    std::unique_ptr<QRhiBuffer> newVertices(rhi->newBuffer(
        QRhiBuffer::Dynamic, QRhiBuffer::VertexBuffer,
        static_cast<quint32>(newCapacity * 4 * sizeof(SpriteVertex))));
    std::unique_ptr<QRhiBuffer> newIndices(rhi->newBuffer(
        QRhiBuffer::Dynamic, QRhiBuffer::IndexBuffer,
        static_cast<quint32>(newCapacity * 6 * sizeof(std::uint32_t))));
    if (!newVertices->create() || !newIndices->create()) {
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
    update->updateDynamicBuffer(
        newIndices.get(), 0,
        static_cast<quint32>(n.indexStaging.size() * sizeof(std::uint32_t)),
        n.indexStaging.data());
    n.vertices = std::move(newVertices);
    n.indices = std::move(newIndices);
    n.quadCapacity = newCapacity;
  }

  update->updateDynamicBuffer(n.lights.get(), 0, sizeof(lighting),
                              lighting.data());
  if (!n.vertexStaging.empty()) {
    update->updateDynamicBuffer(
        n.vertices.get(), 0,
        static_cast<quint32>(n.vertexStaging.size() * sizeof(SpriteVertex)),
        n.vertexStaging.data());
  }
  cb->beginPass(target, QColor(18, 22, 30), {1, 0}, update);
  const QRhiCommandBuffer::VertexInput input(n.vertices.get(), 0);
  QRhiGraphicsPipeline *boundPipeline = nullptr;
  QRhiShaderResourceBindings *boundSrb = nullptr;
  bool vertexInputBound = false;
  for (const auto &batch : n.batches) {
    auto *pipeline = n.pipelines[batch.additive ? 1 : 0].get();
    auto *srb =
        n.surfaces.at(batch.asset).bindings[batch.linear ? 1 : 0].get();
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
      cb->setVertexInput(0, 1, &input, n.indices.get(), 0,
                         QRhiCommandBuffer::IndexUInt32);
      vertexInputBound = true;
    }
    cb->drawIndexed(batch.quadCount * 6U, 1, batch.firstQuad * 6U);
  }
  cb->endPass();

  RenderReport report;
  report.dimension = "2d";
  report.tick = frameTick;
  report.drawCalls = n.batches.size();
  report.entitiesRendered = static_cast<std::size_t>(
      std::count(renderedEntities.begin(), renderedEntities.end(), true));
  report.extras.emplace(
      "vertices", schema::OpaqueJson{std::to_string(neededQuads * 6)});
  report.extras.emplace("pointLights",
                        schema::OpaqueJson{std::to_string(points.size())});
  report.extras.emplace(
      "preparedImages",
      schema::OpaqueJson{
          std::to_string(images ? images->size() : std::size_t{0})});
  return report;
}
} // namespace nodetool::game
