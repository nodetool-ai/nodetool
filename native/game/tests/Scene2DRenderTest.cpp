#include "render/ResourceUpdateBatchGuard.h"
#include "render/Scene2D.h"
#include <QColor>
#include <QImage>
#include <QRegularExpression>
#include <QtTest>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <memory>
#include <rhi/qrhi.h>
#include <string>
#include <vector>

namespace {
using namespace nodetool::game;

struct OffscreenTarget {
  std::unique_ptr<QRhiTexture> colorTex;
  std::unique_ptr<QRhiTextureRenderTarget> target;
  std::unique_ptr<QRhiRenderPassDescriptor> pass;
};

OffscreenTarget createTarget(QRhi *rhi, QSize size, int samples = 1,
                             QRhiTexture::Format format = QRhiTexture::RGBA8) {
  OffscreenTarget out;
  QRhiTexture::Flags flags = QRhiTexture::RenderTarget;
  if (samples == 1) {
    flags |= QRhiTexture::UsedAsTransferSource;
  }
  out.colorTex.reset(rhi->newTexture(format, size, samples, flags));
  if (!out.colorTex->create()) {
    return {};
  }
  QRhiColorAttachment colorAttachment(out.colorTex.get());
  QRhiTextureRenderTargetDescription desc{colorAttachment};
  out.target.reset(rhi->newTextureRenderTarget(desc));
  out.pass.reset(out.target->newCompatibleRenderPassDescriptor());
  out.target->setRenderPassDescriptor(out.pass.get());
  if (!out.target->create()) {
    return {};
  }
  return out;
}

std::unique_ptr<QRhi> createGpuRhi() {
#if defined(Q_OS_MACOS)
  QRhiMetalInitParams params;
  return std::unique_ptr<QRhi>(QRhi::create(QRhi::Metal, &params));
#else
  return {};
#endif
}

QImage renderAndReadback(QRhi *rhi, OffscreenTarget &rt, Scene2D &scene2d,
                         const schema::NativeGame2dDocument &doc,
                         const schema::NativeFrame2D &frame,
                         const std::shared_ptr<const RenderImages> &images, RenderReport &out,
                         const Scene2DSubmissionKey *key = nullptr) {
  QRhiCommandBuffer *cb = nullptr;
  if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess) {
    return {};
  }
  out = key ? scene2d.renderTyped(rhi, cb, rt.target.get(), doc, frame, images, *key)
            : scene2d.renderTyped(rhi, cb, rt.target.get(), doc, frame, images);
  QRhiReadbackResult rb;
  ResourceUpdateBatchGuard rbBatch(rhi->nextResourceUpdateBatch());
  rbBatch->readBackTexture(QRhiReadbackDescription(rt.colorTex.get()), &rb);
  cb->resourceUpdate(rbBatch.take());
  if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) {
    return {};
  }
  rhi->finish();
  if (rb.data.isEmpty() || !rb.pixelSize.isValid()) {
    return {};
  }
  const int w = rb.pixelSize.width();
  const int h = rb.pixelSize.height();
  QImage img(w, h, QImage::Format_RGBA8888);
  const std::size_t rowBytes = static_cast<std::size_t>(rb.data.size()) / static_cast<std::size_t>(h);
  for (int y = 0; y < h; ++y) {
    const int srcY = rhi->isYUpInFramebuffer() ? (h - 1 - y) : y;
    std::memcpy(img.scanLine(y), rb.data.constData() + static_cast<std::size_t>(srcY) * rowBytes,
                static_cast<std::size_t>(w) * 4U);
  }
  return img;
}

schema::NativeGame2dDocument makeBaseDoc(double camW = 8.0, double camH = 8.0) {
  schema::NativeGame2dDocument doc;
  doc.schemaVersion = 5;
  doc.engine = "native-cpp-1";
  doc.dimension = "2d";
  doc.id = "scene2d-opt-test";
  doc.title = "Scene2D Optimization Test";
  doc.initialSceneId = "main";
  doc.camera2d = schema::NativeGame2dEntityCamera2d{.zoom = 1.0, .width = camW, .height = camH};
  schema::NativeGame2dScene sc;
  sc.id = "main";
  doc.scenes.push_back(sc);
  return doc;
}

void addImageAsset(schema::NativeGame2dDocument &doc, const std::string &id,
                   std::optional<schema::NativeGame2dAssetSampling> sampling = std::nullopt) {
  schema::NativeGame2dAsset asset;
  asset.id = id;
  asset.kind = schema::NativeGameAssetKind::Image;
  asset.sampling = sampling;
  doc.assets.push_back(std::move(asset));
}

QImage makeSolidImage(int w, int h, QColor color) {
  QImage img(w, h, QImage::Format_RGBA8888_Premultiplied);
  img.fill(color);
  return img;
}

QImage makeTwoToneAtlas() {
  QImage img(2, 1, QImage::Format_RGBA8888_Premultiplied);
  img.setPixelColor(0, 0, QColor(255, 0, 0, 255));
  img.setPixelColor(1, 0, QColor(0, 0, 255, 255));
  return img;
}
} // namespace

class Scene2DRenderTest : public QObject {
  Q_OBJECT

private slots:
  // R4-1: Empty HUD emits zero draws/uploads; static HUD caches across ticks;
  // dynamic HUD updates only when formatted text or viewport size changes.
  void hudCachingAndEmptyElimination() {
    auto rhi = createGpuRhi();
    if (!rhi) {
      QRhiNullInitParams nullParams;
      rhi.reset(QRhi::create(QRhi::Null, &nullParams));
    }
    QVERIFY(bool(rhi));
    const bool hasGpu = rhi->backend() != QRhi::Null;

    auto rt64 = createTarget(rhi.get(), {64, 64});
    QVERIFY(bool(rt64.target));
    auto rt96 = createTarget(rhi.get(), {96, 64});
    QVERIFY(bool(rt96.target));

    auto images = std::make_shared<RenderImages>();
    images->emplace("white", makeSolidImage(2, 2, Qt::white));

    auto doc = makeBaseDoc(8.0, 8.0);
    addImageAsset(doc, "white");

    schema::NativeFrame2D frame;
    frame.tick = 1;
    frame.score = 10.0;
    frame.health = 100.0;
    frame.sceneId = "main";
    schema::NativeFrameEntity2D ent;
    ent.id = "hero";
    ent.transform = {.x = 0.0, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
    ent.sprite = schema::NativeGame2dEntitySprite{.assetId = "white", .width = 2.0, .height = 2.0};
    frame.entities.push_back(ent);

    Scene2D scene2d;
    RenderReport rep;
    const auto renderEmpty = [&](OffscreenTarget &rt) {
      QRhiCommandBuffer *cb = nullptr;
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      rep = scene2d.renderTyped(rhi.get(), cb, rt.target.get(), doc, frame, images);
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
    };

    // Empty HUD: only 1 sprite draw, 6 vertices, 0 HUD rasterizations/uploads.
    renderEmpty(rt64);
    QCOMPARE(rep.drawCalls, std::size_t(1));
    QCOMPARE(rep.vertices.value_or(0), std::size_t(6));
    auto st = scene2d.stats();
    QCOMPARE(st.hudRasterizations, std::uint64_t(0));
    QCOMPARE(st.hudUploads, std::uint64_t(0));
    QCOMPARE(st.residentTextures, std::size_t(1)); // only "white"

    // Add a static HUD (uses {score}, NOT {tick}).
    schema::NativeGameHudWidgetText hudScore;
    hudScore.kind = "text";
    hudScore.id = "score";
    hudScore.bounds = {0.05, 0.05, 0.9, 0.4};
    hudScore.text = "SCORE {score}";
    doc.hud.push_back(hudScore);

    renderEmpty(rt64);
    QCOMPARE(rep.drawCalls, std::size_t(2)); // 1 sprite + 1 HUD
    QCOMPARE(rep.vertices.value_or(0), std::size_t(12));
    st = scene2d.stats();
    QCOMPARE(st.hudRasterizations, std::uint64_t(1));
    QCOMPARE(st.hudUploads, std::uint64_t(1));
    QCOMPARE(st.residentTextures, std::size_t(2)); // "white" + HUD
    const std::uint64_t pipelinesAfterFirst = st.pipelineBuilds;

    // Advance tick (HUD has no {tick}) -> cache hit, 0 new rasterizations/uploads.
    frame.tick = 42;
    renderEmpty(rt64);
    QCOMPARE(rep.drawCalls, std::size_t(2));
    st = scene2d.stats();
    QCOMPARE(st.hudRasterizations, std::uint64_t(1));
    QCOMPARE(st.hudUploads, std::uint64_t(1));

    // Change score -> cache miss, re-rasterizes & re-uploads without pipeline rebuild.
    frame.score = 25.0;
    renderEmpty(rt64);
    st = scene2d.stats();
    QCOMPARE(st.hudRasterizations, std::uint64_t(2));
    QCOMPARE(st.hudUploads, std::uint64_t(2));
    QCOMPARE(st.pipelineBuilds, pipelinesAfterFirst);

    // Resize HUD target (64x64 -> 96x64) -> re-creates HUD texture, ZERO pipeline rebuild (R4-15).
    renderEmpty(rt96);
    st = scene2d.stats();
    QCOMPARE(st.hudRasterizations, std::uint64_t(3));
    QCOMPARE(st.hudUploads, std::uint64_t(3));
    QCOMPARE(st.pipelineBuilds, pipelinesAfterFirst);

    // Verify rendered HUD pixels on real GPU.
    if (hasGpu) {
      schema::NativeGameHudWidgetButton btn;
      btn.kind = "button";
      btn.id = "panel";
      btn.bounds = {0.0, 0.0, 1.0, 1.0};
      btn.text = "HI";
      btn.action = "hi";
      doc.hud = {btn};
      const QImage img = renderAndReadback(rhi.get(), rt64, scene2d, doc, frame, images, rep);
      QVERIFY(!img.isNull());
      const QColor corner = img.pixelColor(8, 8);
      QVERIFY2(corner.red() > 25 && corner.blue() > 40,
               qPrintable(QString("Expected HUD button fill, got rgb(%1,%2,%3)")
                              .arg(corner.red())
                              .arg(corner.green())
                              .arg(corner.blue())));
    }

    // Clearing HUD releases HUD texture and eliminates HUD draw call.
    doc.hud.clear();
    renderEmpty(rt64);
    QCOMPARE(rep.drawCalls, std::size_t(1));
    QCOMPARE(rep.vertices.value_or(0), std::size_t(6));
    st = scene2d.stats();
    QCOMPARE(st.residentTextures, std::size_t(1));
  }

  // R4-2 + R4-4: Alternating lit/unlit sprites share one batch (drawCalls == 1)
  // and render exact lit/unlit/radius-culled colors on real GPU.
  void unlitBypassAndMixedBatching() {
    auto rhi = createGpuRhi();
    if (!rhi) {
      QRhiNullInitParams nullParams;
      rhi.reset(QRhi::create(QRhi::Null, &nullParams));
    }
    QVERIFY(bool(rhi));
    const bool hasGpu = rhi->backend() != QRhi::Null;

    auto rt = createTarget(rhi.get(), {128, 64});
    QVERIFY(bool(rt.target));

    auto images = std::make_shared<RenderImages>();
    images->emplace("white", makeSolidImage(2, 2, Qt::white));

    auto doc = makeBaseDoc(12.0, 6.0);
    addImageAsset(doc, "white");
    schema::NativeGame2dSceneLighting lighting;
    lighting.ambient = {.color = "#ffffff", .intensity = 0.0};
    // Red point light centered on sprite 1 (x = -1.5, y = 0), radius = 1.5.
    lighting.points.push_back(
        {.x = -1.5, .y = 0.0, .color = "#ff0000", .intensity = 1.0, .radius = 1.5, .falloff = 1.0});
    doc.lighting = lighting;

    schema::NativeFrame2D frame;
    frame.tick = 1;
    frame.sceneId = "main";

    // 4 alternating unlit/lit sprites sharing the same atlas and layer.
    const std::array<double, 4> xs = {-4.5, -1.5, 1.5, 4.5};
    const std::array<bool, 4> unlits = {true, false, true, false};
    for (std::size_t i = 0; i < 4; ++i) {
      schema::NativeFrameEntity2D e;
      e.id = "s" + std::to_string(i);
      e.transform = {.x = xs[i], .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
      e.sprite = schema::NativeGame2dEntitySprite{
          .assetId = "white", .width = 2.0, .height = 2.0, .layer = 0, .unlit = unlits[i]};
      frame.entities.push_back(std::move(e));
    }

    Scene2D scene2d;
    RenderReport rep;
    const QImage img = renderAndReadback(rhi.get(), rt, scene2d, doc, frame, images, rep);
    // All 4 alternating lit/unlit sprites collapse into ONE single draw call (R4-4).
    QCOMPARE(rep.drawCalls, std::size_t(1));
    QCOMPARE(rep.entitiesRendered, std::size_t(4));
    QCOMPARE(rep.vertices.value_or(0), std::size_t(24));

    if (hasGpu) {
      QVERIFY(!img.isNull());
      // x in [-6, 6] maps to pixel [0, 128]:
      // s0 (x=-4.5, unlit): px ~ 16 -> bright white
      const QColor c0 = img.pixelColor(16, 32);
      QVERIFY2(c0.red() > 240 && c0.green() > 240 && c0.blue() > 240, "Unlit s0 must be white");
      // s1 (x=-1.5, lit at light center): px ~ 48 -> bright red
      const QColor c1 = img.pixelColor(48, 32);
      QVERIFY2(c1.red() > 230 && c1.green() < 20 && c1.blue() < 20, "Lit s1 must be red");
      // s2 (x=+1.5, unlit): px ~ 80 -> bright white
      const QColor c2 = img.pixelColor(80, 32);
      QVERIFY2(c2.red() > 240 && c2.green() > 240 && c2.blue() > 240, "Unlit s2 must be white");
      // s3 (x=+4.5, lit outside light radius): px ~ 112 -> black
      const QColor c3 = img.pixelColor(112, 32);
      QVERIFY2(c3.red() < 10 && c3.green() < 10 && c3.blue() < 10, "Dark lit s3 must be black");
    }
  }

  // R4-3: Contiguous repeating and mirrored background tiles merge into 1 batch per background
  // while preserving mirror UV alternation and separate-background boundaries.
  void repeatingAndMirroredBackgroundBatching() {
    auto rhi = createGpuRhi();
    if (!rhi) {
      QRhiNullInitParams nullParams;
      rhi.reset(QRhi::create(QRhi::Null, &nullParams));
    }
    QVERIFY(bool(rhi));
    const bool hasGpu = rhi->backend() != QRhi::Null;

    auto rt = createTarget(rhi.get(), {128, 128});
    QVERIFY(bool(rt.target));

    auto images = std::make_shared<RenderImages>();
    images->emplace("atlas", makeTwoToneAtlas());

    auto doc = makeBaseDoc(8.0, 8.0);
    addImageAsset(doc, "atlas", schema::NativeGame2dAssetSampling::Nearest);

    schema::NativeGame2dSceneBackgroundsItem bg;
    bg.id = "bg0";
    bg.assetId = "atlas";
    bg.width = 2.0;
    bg.height = 2.0;
    bg.layer = -100;
    bg.parallax = {.x = 0.0, .y = 0.0};
    bg.scrollRate = {.x = 0.0, .y = 0.0};
    bg.mode = schema::NativeGame2dSceneBackgroundsItemMode::Repeat;
    doc.backgrounds.push_back(bg);

    schema::NativeFrame2D frame;
    frame.tick = 1;
    frame.sceneId = "main";

    Scene2D scene2d;
    RenderReport repRepeat;
    const QImage repeatImg = renderAndReadback(rhi.get(), rt, scene2d, doc, frame, images, repRepeat);
    // 25+ covering tiles collapse into ONE draw call!
    QCOMPARE(repRepeat.drawCalls, std::size_t(1));
    QVERIFY(repRepeat.vertices.value_or(0) >= std::size_t(16 * 6));

    // Mirror mode also collapses into ONE draw call, with flipped adjacent tile pixels!
    doc.backgrounds[0].mode = schema::NativeGame2dSceneBackgroundsItemMode::Mirror;
    RenderReport repMirror;
    const QImage mirrorImg = renderAndReadback(rhi.get(), rt, scene2d, doc, frame, images, repMirror);
    QCOMPARE(repMirror.drawCalls, std::size_t(1));
    QCOMPARE(repMirror.vertices.value_or(0), repRepeat.vertices.value_or(0));

    if (hasGpu) {
      QVERIFY(!repeatImg.isNull() && !mirrorImg.isNull());
      // Tile ix=0 spans world x in [-1, 1] (left half red, right half blue).
      // Tile ix=1 spans world x in [1, 3]: Repeat has red on [1, 2], Mirror flips it to blue on [1, 2].
      // World x = 1.5 -> pixel x = (1.5 + 4.0) / 8.0 * 128 = 88.
      const QColor repPx = repeatImg.pixelColor(88, 64);
      const QColor mirPx = mirrorImg.pixelColor(88, 64);
      QVERIFY2(repPx.red() > 220 && repPx.blue() < 20, "Repeat tile ix=1 left half must be red");
      QVERIFY2(mirPx.blue() > 220 && mirPx.red() < 20, "Mirror tile ix=1 left half must be blue");
    }

    // Two separately authored backgrounds preserve their separate batch boundary.
    auto bg2 = doc.backgrounds[0];
    bg2.id = "bg1";
    bg2.layer = -99;
    doc.backgrounds.push_back(bg2);
    RenderReport repTwoBg;
    (void)renderAndReadback(rhi.get(), rt, scene2d, doc, frame, images, repTwoBg);
    QCOMPARE(repTwoBg.drawCalls, std::size_t(2));
  }

  // R4-5 + R4-6 + R4-7 + R4-8: Source-group sorting, pivot-safe tile culling,
  // rotated/negatively-scaled/trimmed parity, and dense hierarchy resolution.
  void sourceGroupSortingCullingAndHierarchy() {
    auto rhi = createGpuRhi();
    if (!rhi) {
      QRhiNullInitParams nullParams;
      rhi.reset(QRhi::create(QRhi::Null, &nullParams));
    }
    QVERIFY(bool(rhi));
    const bool hasGpu = rhi->backend() != QRhi::Null;

    auto rt = createTarget(rhi.get(), {128, 128});
    QVERIFY(bool(rt.target));

    auto images = std::make_shared<RenderImages>();
    images->emplace("white", makeSolidImage(4, 4, Qt::white));

    auto doc = makeBaseDoc(8.0, 8.0);
    schema::NativeGame2dAsset pivotAsset;
    pivotAsset.id = "white";
    pivotAsset.kind = schema::NativeGameAssetKind::Image;
    pivotAsset.pivot = schema::NativeGame2dAssetPivot{.x = 0.0, .y = 0.5};
    doc.assets.push_back(pivotAsset);

    schema::NativeFrame2D frame;
    frame.tick = 1;
    frame.sceneId = "main";

    // Large tilemap with 1,000 offscreen tiles + 1 edge tile whose non-centered pivot (0, 0.5)
    // shifts it INTO the viewport (tile center at x=-4.4, width=2 -> spans [-4.4, -2.4], visible!).
    schema::NativeFrameEntity2D tmEnt;
    tmEnt.id = "tm";
    tmEnt.transform = {.x = 0.0, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
    schema::NativeGame2dEntityTilemap tm;
    tm.assetId = "white";
    tm.layer = 0;
    for (int i = 0; i < 1000; ++i) {
      tm.tiles.push_back({.x = 100.0 + double(i) * 2.0, .y = 0.0, .width = 1.0, .height = 1.0});
    }
    tm.tiles.push_back({.x = -4.4, .y = 0.0, .width = 2.0, .height = 2.0});
    tmEnt.tilemap = tm;
    // Also attach a red sprite on the SAME entity and SAME layer (0) to verify
    // sprite-before-tilemap ordering (tilemap draws on top of sprite when overlapping).
    tmEnt.sprite = schema::NativeGame2dEntitySprite{
        .assetId = "white", .width = 2.0, .height = 2.0, .layer = 0, .tint = "#ff0000"};
    frame.entities.push_back(tmEnt);

    // Parent/child hierarchy without frame.worldTransforms (tests local-to-world composition).
    schema::NativeFrameEntity2D parent;
    parent.id = "parent";
    parent.transform = {.x = 1.0, .y = 0.0, .rotation = 0.0, .scaleX = -1.0, .scaleY = 1.0};
    frame.entities.push_back(parent);

    schema::NativeFrameEntity2D child;
    child.id = "child";
    child.parentId = "parent";
    // Parent scaleX = -1 flips child local x=-1 to world x = 1 + (-1)*(-1) = +2, scaleX = -1.
    // With pivot.x=0 and scaleX=-1, width=2 shifts quad to [0, 2] -> center at x=1.
    child.transform = {.x = -1.0, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
    child.sprite = schema::NativeGame2dEntitySprite{
        .assetId = "white", .width = 2.0, .height = 2.0, .layer = 1, .tint = "#00ff00"};
    frame.entities.push_back(child);

    Scene2D scene2d;
    RenderReport rep;
    const QImage img = renderAndReadback(rhi.get(), rt, scene2d, doc, frame, images, rep);
    // 1000 offscreen tiles culled; surviving = 1 sprite (tmEnt) + 1 pivot-edge tile + 1 child sprite = 3 quads.
    QCOMPARE(rep.entitiesRendered, std::size_t(2));
    QCOMPARE(rep.vertices.value_or(0), std::size_t(18));
    QCOMPARE(rep.drawCalls, std::size_t(1)); // all 3 share "white" Nearest alpha pipeline!

    if (hasGpu) {
      QVERIFY(!img.isNull());
      // Edge tile with pivot.x=0 at x=-4.4, width=2 spans [-4.4, -2.4] -> world x=-3.0 is pixel x=16.
      const QColor edgeTilePx = img.pixelColor(16, 64);
      QVERIFY2(edgeTilePx.red() > 220 && edgeTilePx.green() > 220 && edgeTilePx.blue() > 220,
               "Pivot-displaced edge tile must NOT be falsely culled");
      // Child sprite spans [0, 2] -> world x=1.0 is pixel x=80 -> green!
      const QColor childPx = img.pixelColor(80, 64);
      QVERIFY2(childPx.green() > 220 && childPx.red() < 20, "Parent-composed child must be green");
    }
  }

  // R4-9: Bounded nearest-light selection (exact tie-breaking) and unchanged UBO upload skip.
  void boundedNearestLightsAndUboSkip() {
    auto rhi = createGpuRhi();
    if (!rhi) {
      QRhiNullInitParams nullParams;
      rhi.reset(QRhi::create(QRhi::Null, &nullParams));
    }
    QVERIFY(bool(rhi));
    const bool hasGpu = rhi->backend() != QRhi::Null;

    auto rt = createTarget(rhi.get(), {64, 64});
    QVERIFY(bool(rt.target));

    auto images = std::make_shared<RenderImages>();
    images->emplace("white", makeSolidImage(2, 2, Qt::white));

    auto doc = makeBaseDoc(4.0, 4.0);
    addImageAsset(doc, "white");
    schema::NativeGame2dSceneLighting lighting;
    lighting.ambient = {.color = "#ffffff", .intensity = 0.0};
    // 31 zero-intensity static lights -> only 1 slot left for entity lights.
    for (int i = 0; i < 31; ++i) {
      lighting.points.push_back(
          {.x = 100.0, .y = 0.0, .color = "#ffffff", .intensity = 0.0, .radius = 1.0, .falloff = 1.0});
    }
    doc.lighting = lighting;

    schema::NativeFrame2D frame;
    frame.tick = 1;
    frame.sceneId = "main";
    schema::NativeFrameEntity2D bgQuad;
    bgQuad.id = "quad";
    bgQuad.sprite = schema::NativeGame2dEntitySprite{.assetId = "white", .width = 4.0, .height = 4.0};
    frame.entities.push_back(bgQuad);

    // Add 100 distant blue lights + 2 equidistant near lights (first green, second blue).
    // Earlier green light MUST win the tie!
    for (int i = 0; i < 50; ++i) {
      schema::NativeFrameEntity2D farL;
      farL.id = "far_a_" + std::to_string(i);
      farL.transform = {.x = 50.0 + double(i), .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
      farL.light2d = schema::NativeGame2dEntityLight2d{
          .color = "#0000ff", .intensity = 2.0, .radius = 500.0, .falloff = 1.0};
      frame.entities.push_back(std::move(farL));
    }
    schema::NativeFrameEntity2D nearGreen;
    nearGreen.id = "near_green";
    nearGreen.transform = {.x = 0.5, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
    nearGreen.light2d = schema::NativeGame2dEntityLight2d{
        .color = "#00ff00", .intensity = 1.0, .radius = 4.0, .falloff = 1.0};
    frame.entities.push_back(nearGreen);

    schema::NativeFrameEntity2D nearBlueTie;
    nearBlueTie.id = "near_blue_tie";
    nearBlueTie.transform = {.x = -0.5, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
    nearBlueTie.light2d = schema::NativeGame2dEntityLight2d{
        .color = "#0000ff", .intensity = 1.0, .radius = 4.0, .falloff = 1.0};
    frame.entities.push_back(nearBlueTie);

    Scene2D scene2d;
    RenderReport rep1;
    const QImage img1 = renderAndReadback(rhi.get(), rt, scene2d, doc, frame, images, rep1);
    QCOMPARE(rep1.pointLights.value_or(0), std::size_t(32));
    QCOMPARE(scene2d.stats().lightUboUploads, std::uint64_t(1));

    if (hasGpu) {
      QVERIFY(!img1.isNull());
      const QColor center = img1.pixelColor(32, 32);
      QVERIFY2(center.green() > 180 && center.blue() < 20,
               "Earlier equidistant green light must win tie over later blue light");
    }

    // Identical lighting on next frame -> 0 additional light UBO uploads!
    RenderReport rep2;
    (void)renderAndReadback(rhi.get(), rt, scene2d, doc, frame, images, rep2);
    QCOMPARE(scene2d.stats().lightUboUploads, std::uint64_t(1));

    // Changing light intensity triggers exactly 1 new UBO upload.
    frame.entities[51].light2d->intensity = 0.5;
    (void)renderAndReadback(rhi.get(), rt, scene2d, doc, frame, images, rep2);
    QCOMPARE(scene2d.stats().lightUboUploads, std::uint64_t(2));
  }

  // R4-10 + R4-11 + R4-12: Submission cache reuse, compact 84-byte instanced quads,
  // odd per-batch instance offsets on Metal, and dynamic buffer growth > 1024 quads.
  void submissionCacheInstancingAndBufferGrowth() {
    auto rhi = createGpuRhi();
    if (!rhi) {
      QRhiNullInitParams nullParams;
      rhi.reset(QRhi::create(QRhi::Null, &nullParams));
    }
    QVERIFY(bool(rhi));
    const bool hasGpu = rhi->backend() != QRhi::Null;

    auto rt = createTarget(rhi.get(), {128, 64});
    QVERIFY(bool(rt.target));

    auto images = std::make_shared<RenderImages>();
    images->emplace("a", makeSolidImage(2, 2, Qt::white));
    images->emplace("b", makeSolidImage(2, 2, Qt::white));

    auto doc = makeBaseDoc(12.0, 6.0);
    addImageAsset(doc, "a");
    addImageAsset(doc, "b");

    // 5 single-quad batches with alternating textures/blends -> exercises odd firstQuad offsets (0,1,2,3,4).
    schema::NativeFrame2D frame;
    frame.tick = 1;
    frame.sceneId = "main";
    const std::array<const char *, 5> colors = {"#ff0000", "#00ff00", "#0000ff", "#ffff00", "#ff00ff"};
    for (int i = 0; i < 5; ++i) {
      schema::NativeFrameEntity2D e;
      e.id = "b" + std::to_string(i);
      e.transform = {.x = -4.0 + double(i) * 2.0, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
      e.sprite = schema::NativeGame2dEntitySprite{
          .assetId = (i % 2 == 0) ? "a" : "b",
          .width = 1.5,
          .height = 2.0,
          .layer = 0,
          .tint = colors[static_cast<std::size_t>(i)],
          .blend = (i == 3) ? std::optional(schema::NativeGame2dEntitySpriteBlend::Additive)
                            : std::nullopt};
      frame.entities.push_back(std::move(e));
    }

    Scene2D scene2d;
    const Scene2DSubmissionKey key1{&frame, 1U, 1U, 1U};
    RenderReport rep1;
    const QImage img1 = renderAndReadback(rhi.get(), rt, scene2d, doc, frame, images, rep1, &key1);
    QCOMPARE(rep1.drawCalls, std::size_t(5));
    auto st = scene2d.stats();
    QCOMPARE(st.instanceBytesPerQuad, std::size_t(84));
    QCOMPARE(st.lastUploadedInstanceBytes, std::size_t(5 * 84));
    QCOMPARE(st.submissionCacheHits, std::uint64_t(0));

    // Repeat with identical key -> submission cache hit, 0 uploaded instance bytes, exact pixel parity!
    RenderReport rep2;
    const QImage img2 = renderAndReadback(rhi.get(), rt, scene2d, doc, frame, images, rep2, &key1);
    QCOMPARE(rep2.drawCalls, std::size_t(5));
    st = scene2d.stats();
    QCOMPARE(st.submissionCacheHits, std::uint64_t(1));
    QCOMPARE(st.lastUploadedInstanceBytes, std::size_t(0));
    if (hasGpu) {
      QCOMPARE(img2, img1);
      // Verify odd-offset batch #1 (x=-2, green) and #3 (x=+2, additive yellow).
      const QColor gPx = img1.pixelColor(42, 32);
      const QColor yPx = img1.pixelColor(85, 32);
      QVERIFY2(gPx.green() > 220 && gPx.red() < 20, "Odd-offset batch #1 must render green");
      QVERIFY2(yPx.red() > 220 && yPx.green() > 220 && yPx.blue() < 40,
               "Odd-offset additive batch #3 must render yellow");
    }

    // Dynamic instance buffer growth beyond InitialQuadCapacity2D (1024 -> 1500 quads).
    schema::NativeFrame2D bigFrame;
    bigFrame.tick = 2;
    bigFrame.sceneId = "main";
    for (int i = 0; i < 1500; ++i) {
      schema::NativeFrameEntity2D e;
      e.id = "q" + std::to_string(i);
      e.transform = {.x = 0.0, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
      e.sprite = schema::NativeGame2dEntitySprite{.assetId = "a", .width = 1.0, .height = 1.0};
      bigFrame.entities.push_back(std::move(e));
    }
    const Scene2DSubmissionKey key2{&bigFrame, 2U, 1U, 1U};
    RenderReport bigRep;
    (void)renderAndReadback(rhi.get(), rt, scene2d, doc, bigFrame, images, bigRep, &key2);
    QCOMPARE(bigRep.drawCalls, std::size_t(1));
    QCOMPARE(bigRep.vertices.value_or(0), std::size_t(1500 * 6));
    QCOMPARE(scene2d.stats().lastUploadedInstanceBytes, std::size_t(1500 * 84));
  }

  // R4-14 + R4-15: Lazy textures & single-mode SRBs, pipeline retention across resize/reload,
  // and pipeline rebuild on incompatible render-pass format/sample-count change.
  void lazyTexturesSrbsAndPipelineRetention() {
    auto rhi = createGpuRhi();
    if (!rhi) {
      QRhiNullInitParams nullParams;
      rhi.reset(QRhi::create(QRhi::Null, &nullParams));
    }
    QVERIFY(bool(rhi));

    auto rt64 = createTarget(rhi.get(), {64, 64}, 1, QRhiTexture::RGBA8);
    QVERIFY(bool(rt64.target));
    auto rt128 = createTarget(rhi.get(), {128, 96}, 1, QRhiTexture::RGBA8);
    QVERIFY(bool(rt128.target));

    auto images = std::make_shared<RenderImages>();
    auto doc = makeBaseDoc(8.0, 8.0);
    for (int i = 0; i < 10; ++i) {
      const std::string id = "img_" + std::to_string(i);
      images->emplace(id, makeSolidImage(4, 4, Qt::white));
      addImageAsset(doc, id, schema::NativeGame2dAssetSampling::Nearest);
    }

    schema::NativeFrame2D frame;
    frame.tick = 1;
    frame.sceneId = "main";
    // Visible img_0 (Nearest) + offscreen img_1 (should NOT upload GPU texture!).
    schema::NativeFrameEntity2D vis;
    vis.id = "vis";
    vis.sprite = schema::NativeGame2dEntitySprite{.assetId = "img_0", .width = 2.0, .height = 2.0};
    frame.entities.push_back(vis);

    schema::NativeFrameEntity2D off;
    off.id = "off";
    off.transform = {.x = 500.0, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
    off.sprite = schema::NativeGame2dEntitySprite{.assetId = "img_1", .width = 2.0, .height = 2.0};
    frame.entities.push_back(off);

    Scene2D scene2d;
    const auto renderOnce = [&](OffscreenTarget &rt,
                                const std::shared_ptr<const RenderImages> &imgs) -> RenderReport {
      QRhiCommandBuffer *cb = nullptr;
      if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess) {
        return {};
      }
      const RenderReport r = scene2d.renderTyped(rhi.get(), cb, rt.target.get(), doc, frame, imgs);
      if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) {
        return {};
      }
      return r;
    };

    const RenderReport rep1 = renderOnce(rt64, images);
    QCOMPARE(rep1.preparedImages.value_or(0), std::size_t(10));
    auto st = scene2d.stats();
    QCOMPARE(st.residentTextures, std::size_t(1)); // ONLY img_0 uploaded!
    QCOMPARE(st.residentSrbs, std::size_t(1));     // ONLY Nearest SRB created!
    QCOMPARE(st.textureUploads, std::uint64_t(1));
    QCOMPARE(st.pipelineBuilds, std::uint64_t(1)); // ONLY alpha pipeline built!

    // Switch img_0 to Linear sampling: reuses texture (0 uploads), creates 2nd SRB.
    doc.assets[0].sampling = schema::NativeGame2dAssetSampling::Linear;
    (void)renderOnce(rt64, images);
    st = scene2d.stats();
    QCOMPARE(st.residentTextures, std::size_t(1));
    QCOMPARE(st.residentSrbs, std::size_t(2));
    QCOMPARE(st.textureUploads, std::uint64_t(1));
    QCOMPARE(st.pipelineBuilds, std::uint64_t(1));

    // Resize render target (64x64 -> 128x96) AND reload RenderImages:
    // pipelines MUST be retained (pipelineBuilds stays 1)!
    auto images2 = std::make_shared<RenderImages>(*images);
    (void)renderOnce(rt128, images2);
    st = scene2d.stats();
    QCOMPARE(st.pipelineBuilds, std::uint64_t(1));
    QCOMPARE(st.residentTextures, std::size_t(1));
    QCOMPARE(st.residentSrbs, std::size_t(1));

    // Render to an incompatible RGBA16F render target format: pipeline MUST rebuild!
    if (rhi->isTextureFormatSupported(QRhiTexture::RGBA16F)) {
      auto rt16f = createTarget(rhi.get(), {64, 64}, 1, QRhiTexture::RGBA16F);
      if (rt16f.target) {
        (void)renderOnce(rt16f, images2);
        QCOMPARE(scene2d.stats().pipelineBuilds, std::uint64_t(2));
      }
    }
  }

  // Transactional rollback across lazy texture, HUD, and overlay staging on both Null and Metal.
  void failedFrameRollbackReleasesBatchAndRecoversPixels() {
    const auto runCheck = [&](QRhi *rhi, bool checkPixels) {
      auto rt = createTarget(rhi, {64, 64});
      QVERIFY(bool(rt.target));

      const auto countAvailableBatches = [&]() -> std::size_t {
        QTest::ignoreMessage(QtWarningMsg,
                             QRegularExpression("Resource update batch pool exhausted.*"));
        std::vector<ResourceUpdateBatchGuard> held;
        while (held.size() < 256) {
          QRhiResourceUpdateBatch *batch = rhi->nextResourceUpdateBatch();
          if (batch == nullptr) {
            break;
          }
          held.emplace_back(batch);
        }
        return held.size();
      };

      auto images = std::make_shared<RenderImages>();
      images->emplace("atlas", makeSolidImage(4, 4, QColor(0, 255, 0, 255)));

      auto doc = makeBaseDoc(4.0, 4.0);
      addImageAsset(doc, "atlas");

      schema::NativeFrame2D validFrame;
      validFrame.tick = 1;
      validFrame.sceneId = "main";
      schema::NativeFrameEntity2D ent;
      ent.id = "quad";
      ent.sprite = schema::NativeGame2dEntitySprite{
          .assetId = "atlas", .width = 4.0, .height = 4.0, .unlit = true};
      validFrame.entities.push_back(ent);

      Scene2D scene2d;
      const std::size_t initialPool = countAvailableBatches();
      QVERIFY(initialPool > 0);

      // Repeatedly fail after staging lazy texture/HUD/overlay with >32 static lights, missing asset,
      // bad atlas frame, parent cycle, and missing parent.
      for (int attempt = 0; attempt < 40; ++attempt) {
        auto badDoc = doc;
        auto badFrame = validFrame;
        const int mode = attempt % 5;
        if (mode == 0) {
          badFrame.entities[0].sprite->frame =
              schema::NativeGame2dEntitySpriteFrame{.x = 2, .y = 0, .width = 4, .height = 2};
        } else if (mode == 1) {
          badFrame.entities[0].sprite->assetId = "missing";
        } else if (mode == 2) {
          badFrame.entities[0].parentId = "nonexistent";
        } else if (mode == 3) {
          badFrame.entities[0].parentId = "quad";
        } else {
          schema::NativeGame2dSceneLighting overflow;
          for (int l = 0; l < 33; ++l) {
            overflow.points.push_back(
                {.x = 0.0, .y = 0.0, .color = "#ffffff", .intensity = 1.0, .radius = 1.0, .falloff = 1.0});
          }
          badDoc.lighting = overflow;
          schema::NativeGameHudWidgetButton btn;
          btn.kind = "button";
          btn.id = "b";
          btn.bounds = {0.0, 0.0, 1.0, 1.0};
          btn.text = "FAIL";
          btn.action = "fail";
          badDoc.hud.push_back(btn);
        }
        QRhiCommandBuffer *cb = nullptr;
        QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
        bool threw = false;
        try {
          (void)scene2d.renderTyped(rhi, cb, rt.target.get(), badDoc, badFrame, images);
        } catch (const Error &) {
          threw = true;
        }
        QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
        QVERIFY(threw);
      }
      QCOMPARE(countAvailableBatches(), initialPool);
      QCOMPARE(scene2d.stats().residentTextures, std::size_t(0));

      // Valid frame reusing exact same `images` pointer must upload and render clean green pixels.
      RenderReport rep;
      const QImage img = renderAndReadback(rhi, rt, scene2d, doc, validFrame, images, rep);
      QCOMPARE(rep.drawCalls, std::size_t(1));
      QCOMPARE(rep.entitiesRendered, std::size_t(1));
      if (checkPixels) {
        Scene2D clean;
        RenderReport cleanRep;
        const QImage cleanImg = renderAndReadback(rhi, rt, clean, doc, validFrame, images, cleanRep);
        QCOMPARE(img, cleanImg);
        const QColor c = img.pixelColor(32, 32);
        QVERIFY2(c.green() > 200 && c.red() < 20 && c.blue() < 20, "Recovered sprite must be green");
      }

      // Overlay rollback: fail after staging 1x1 white overlay upload, then recover cleanly.
      EditorOverlayState ov;
      ov.mask = OverlayGrid;
      scene2d.setEditorOverlay(ov);
      schema::NativeFrame2D emptyFrame;
      emptyFrame.tick = 2;
      emptyFrame.sceneId = "main";
      auto badLightsDoc = doc;
      schema::NativeGame2dSceneLighting overflow;
      for (int l = 0; l < 33; ++l) {
        overflow.points.push_back(
            {.x = 0.0, .y = 0.0, .color = "#ffffff", .intensity = 1.0, .radius = 1.0, .falloff = 1.0});
      }
      badLightsDoc.lighting = overflow;
      {
        QRhiCommandBuffer *cb = nullptr;
        QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
        bool threw = false;
        try {
          (void)scene2d.renderTyped(rhi, cb, rt.target.get(), badLightsDoc, emptyFrame, images);
        } catch (const Error &e) {
          threw = (e.code == "resource_limit");
        }
        QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
        QVERIFY(threw);
        QCOMPARE(countAvailableBatches(), initialPool);
      }

      RenderReport ovRep;
      const QImage ovImg = renderAndReadback(rhi, rt, scene2d, doc, emptyFrame, images, ovRep);
      QCOMPARE(ovRep.drawCalls, std::size_t(1)); // 1 overlay batch, 0 empty HUD
      if (checkPixels) {
        const QColor xAxis = ovImg.pixelColor(48, 32);
        QVERIFY2(xAxis.red() > 120 && xAxis.red() > xAxis.green() + 40,
                 "Recovered 2D overlay must render visible red X axis");
      }
    };

    {
      QRhiNullInitParams nullParams;
      std::unique_ptr<QRhi> nullRhi(QRhi::create(QRhi::Null, &nullParams));
      QVERIFY(bool(nullRhi));
      runCheck(nullRhi.get(), false);
      if (QTest::currentTestFailed()) {
        return;
      }
    }
    if (auto gpuRhi = createGpuRhi()) {
      runCheck(gpuRhi.get(), true);
    }
  }
};

QTEST_MAIN(Scene2DRenderTest)
#include "Scene2DRenderTest.moc"
