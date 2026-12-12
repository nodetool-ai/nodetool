#include "NativeGameJsonCodec.h"
#include "boundary/RuntimeJsonCodec.h"
#include "render/EditorOverlayPass3D.h"
#include "render/GameViewport.h"
#include "render/ResourceUpdateBatchGuard.h"
#include "render/Scene3D.h"
#include "render/Scene3DPassTypes.h"
#include "render/Sky3D.h"
#include <QBuffer>
#include <QFile>
#include <QGuiApplication>
#include <QKeyEvent>
#include <QMatrix4x4>
#include <QMouseEvent>
#include <QOffscreenSurface>
#include <QQuaternion>
#include <QSurfaceFormat>
#include <QTemporaryDir>
#include <QVector3D>
#include <QVector4D>
#include <QtTest>
#include <cstdio>
#include <limits>
#include <rhi/qrhi_platform.h>
#if QT_CONFIG(vulkan)
#include <QVulkanInstance>
#endif
static void initializePbrShaders() { Q_INIT_RESOURCE(game_pbr_shaders); }
using namespace nodetool::game;
using Json = nlohmann::json;

namespace {
template <typename Fn> int runOnGpuBackends(QRhi::Flags flags, Fn &&run) {
  const QByteArray requested = qgetenv("QSG_RHI_BACKEND").trimmed().toLower();
  const bool enableDebugLayer = qEnvironmentVariableIntValue("QT_RHI_DEBUG_LAYER") != 0 ||
                                qEnvironmentVariableIntValue("QSG_RHI_DEBUG_LAYER") != 0;
  int testedBackends = 0;

  const auto tryMetal = [&]() {
#ifdef Q_OS_MACOS
    QRhiMetalInitParams metalParams;
    std::unique_ptr<QRhi> metalRhi(QRhi::create(QRhi::Metal, &metalParams, flags));
    if (metalRhi) {
      std::fprintf(stdout, "[rhi] backend=Metal\n");
      std::fflush(stdout);
      run(metalRhi.get());
      if (QTest::currentTestFailed()) {
        return;
      }
      ++testedBackends;
    }
#endif
  };

  const auto tryVulkan = [&]() {
#if QT_CONFIG(vulkan)
    auto vkInstance = std::make_unique<QVulkanInstance>();
    vkInstance->setApiVersion(QVersionNumber(1, 1));
    vkInstance->setExtensions(QRhiVulkanInitParams::preferredInstanceExtensions());
    if (enableDebugLayer) {
      vkInstance->setLayers({QByteArrayLiteral("VK_LAYER_KHRONOS_validation")});
    }
    if (!vkInstance->create()) {
      return;
    }
    QRhiVulkanInitParams vkParams;
    vkParams.inst = vkInstance.get();
    std::unique_ptr<QRhi> vkRhi(QRhi::create(QRhi::Vulkan, &vkParams, flags));
    if (vkRhi) {
      std::fprintf(stdout, "[rhi] backend=Vulkan\n");
      std::fflush(stdout);
      run(vkRhi.get());
      if (QTest::currentTestFailed()) {
        return;
      }
      ++testedBackends;
    }
#else
    (void)enableDebugLayer;
#endif
  };

  const auto tryOpenGl = [&]() {
    QRhiGles2InitParams glParams;
    std::unique_ptr<QOffscreenSurface> glSurface;
#ifdef Q_OS_MACOS
    if (QGuiApplication::platformName() == QLatin1String("offscreen") && requested != "opengl" &&
        requested != "gl" && requested != "gles2") {
      return;
    }
    QSurfaceFormat format;
    format.setVersion(3, 3);
    format.setProfile(QSurfaceFormat::CoreProfile);
    glParams.format = format;
    glSurface.reset(QRhiGles2InitParams::newFallbackSurface(format));
#else
    glSurface.reset(QRhiGles2InitParams::newFallbackSurface());
#endif
    glParams.fallbackSurface = glSurface.get();
    std::unique_ptr<QRhi> glRhi(QRhi::create(QRhi::OpenGLES2, &glParams, flags));
    if (glRhi) {
      std::fprintf(stdout, "[rhi] backend=OpenGLES2\n");
      std::fflush(stdout);
      run(glRhi.get());
      if (QTest::currentTestFailed()) {
        return;
      }
      ++testedBackends;
    }
  };

  if (requested == "metal") {
    tryMetal();
  } else if (requested == "vulkan") {
    tryVulkan();
  } else if (requested == "opengl" || requested == "gl" || requested == "gles2") {
    tryOpenGl();
  } else {
    tryMetal();
    if (QTest::currentTestFailed()) {
      return testedBackends;
    }
    tryOpenGl();
    if (QTest::currentTestFailed()) {
      return testedBackends;
    }
    if (testedBackends == 0) {
      tryVulkan();
    }
  }
  return testedBackends;
}
} // namespace
class RenderTest final : public QObject {
  Q_OBJECT
private slots:
  void firstPersonPointerDeltasStayRaw() {
    GameViewport viewport;
    viewport.setDocumentTyped(schema::fromJson_NativeGameDocument(
        {{"dimension", "3d"}, {"camera", {{"kind", "firstPerson"}}}}));
    std::vector<TickInput> input;
    viewport.setInputHandlerTyped([&](const TickInput &value) { input.push_back(value); });
    const auto pointer = [&](QEvent::Type type, QPointF position, Qt::MouseButton button,
                             Qt::MouseButtons buttons) {
      QMouseEvent event(type, position, position, button, buttons, Qt::NoModifier);
      QCoreApplication::sendEvent(&viewport, &event);
    };
    pointer(QEvent::MouseButtonPress, {10, 20}, Qt::RightButton, Qt::RightButton);
    pointer(QEvent::MouseMove, {17, 15}, Qt::NoButton, Qt::RightButton);
    pointer(QEvent::MouseButtonRelease, {17, 15}, Qt::RightButton, Qt::NoButton);
    pointer(QEvent::MouseMove, {30, 30}, Qt::NoButton, Qt::NoButton);
    QCOMPARE(input.size(), std::size_t(1));
    QVERIFY(input[0].look.has_value());
    QCOMPARE(input[0].look->x, 7.0);
    QCOMPARE(input[0].look->y, -5.0);
    viewport.setDocumentTyped(schema::fromJson_NativeGameDocument(
        {{"dimension", "3d"}, {"camera", {{"position", {0, 0, 5}}, {"target", {0, 0, 0}}}}}));
    pointer(QEvent::MouseButtonPress, {10, 20}, Qt::RightButton, Qt::RightButton);
    pointer(QEvent::MouseMove, {17, 15}, Qt::NoButton, Qt::RightButton);
    QCOMPARE(input.size(), std::size_t(1));
  }
  void autoRepeatKeepsPhysicalKeyHeld_data() {
    QTest::addColumn<int>("key");
    QTest::newRow("move-w") << int(Qt::Key_W);
    QTest::newRow("sprint-shift") << int(Qt::Key_Shift);
    QTest::newRow("jump-space") << int(Qt::Key_Space);
  }
  void autoRepeatKeepsPhysicalKeyHeld() {
    QFETCH(int, key);
    GameViewport viewport;
    bool held = false;
    std::vector<Json> input;
    viewport.setInputHandlerTyped([&](const TickInput &typed) {
      const auto value = boundary::tickInputToJson(typed);
      input.push_back(value);
      held = value.at("pressed").get<bool>();
    });
    const auto send = [&](QEvent::Type type, bool repeat) {
      const auto modifiers = key == Qt::Key_Shift ? Qt::ShiftModifier : Qt::NoModifier;
      QKeyEvent event(type, key, modifiers, QString(), repeat, 1);
      event.setAccepted(false);
      QCoreApplication::sendEvent(&viewport, &event);
      return event.isAccepted();
    };
    QVERIFY(send(QEvent::KeyPress, false));
    QVERIFY(held);
    QCOMPARE(input.size(), std::size_t(1));
    QCOMPARE(input.front().at("key"), Json(key));
    for (int repeat = 0; repeat < 3; ++repeat) {
      QVERIFY(send(QEvent::KeyRelease, true));
      QVERIFY(held);
      QCOMPARE(input.size(), std::size_t(1));
      QVERIFY(send(QEvent::KeyPress, true));
      QVERIFY(held);
      QCOMPARE(input.size(), std::size_t(1));
    }
    QVERIFY(send(QEvent::KeyRelease, false));
    QVERIFY(!held);
    QCOMPARE(input.size(), std::size_t(2));
    QCOMPARE(input.back().at("pressed"), Json(false));
    // Late repeat events cannot restore a key that was physically released.
    QVERIFY(send(QEvent::KeyRelease, true));
    QVERIFY(send(QEvent::KeyPress, true));
    QVERIFY(!held);
    QCOMPARE(input.size(), std::size_t(2));
  }
  void physicalTapProducesOnePressAndRelease() {
    GameViewport viewport;
    std::vector<Json> input;
    viewport.setInputHandlerTyped(
        [&](const TickInput &value) { input.push_back(boundary::tickInputToJson(value)); });
    for (const auto type : {QEvent::KeyPress, QEvent::KeyRelease}) {
      QKeyEvent event(type, Qt::Key_Space, Qt::NoModifier);
      QCoreApplication::sendEvent(&viewport, &event);
    }
    QCOMPARE(input.size(), std::size_t(2));
    QCOMPARE(input[0], (Json{{"key", int(Qt::Key_Space)}, {"pressed", true}}));
    QCOMPARE(input[1], (Json{{"key", int(Qt::Key_Space)}, {"pressed", false}}));
  }
  void boundedRasterPreparation() {
    QTemporaryDir directory;
    QVERIFY(directory.isValid());
    const auto prepare = [&](const QByteArray &encoded, Json extra = Json::object()) {
      QFile file(directory.filePath("image"));
      if (!file.open(QIODevice::WriteOnly) || file.write(encoded) != encoded.size()) {
        throw std::runtime_error("Fixture write failed");
      }
      file.close();
      const std::vector<std::uint8_t> bytes(encoded.begin(), encoded.end());
      const std::string digest = assetDigest(bytes);
      Json entry = {{"id", "image"},
                    {"kind", "image"},
                    {"path", "image"},
                    {"size", encoded.size()},
                    {"digest", digest}};
      entry.update(extra);
      PreparedAssets assets(directory.path().toStdString(),
                            {AssetManifestEntry{.id = "image",
                                                .kind = "image",
                                                .path = "image",
                                                .digest = digest,
                                                .size = static_cast<std::size_t>(encoded.size())}});
      const std::vector<schema::NativeGame2dAsset> typedManifest = {
          schema::fromJson_NativeGame2dAsset(entry)};
      return prepareImagesTyped(assets, typedManifest);
    };
    QImage image(2, 2, QImage::Format_RGBA8888);
    image.fill(Qt::red);
    for (const auto *format : {"PNG", "JPEG"}) {
      QByteArray encoded;
      QBuffer buffer(&encoded);
      buffer.open(QIODevice::WriteOnly);
      QVERIFY(image.save(&buffer, format));
      const auto result = prepare(encoded);
      QCOMPARE(result.at("image").size(), QSize(2, 2));
      bool rejected = false;
      try {
        prepare(encoded, {{"trim", {{"sourceWidth", 1}, {"sourceHeight", 1}, {"x", 0}, {"y", 0}}}});
      } catch (const Error &) {
        rejected = true;
      }
      QVERIFY(rejected);
    }
    bool rejected = false;
    try {
      prepare(QByteArray("<svg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/>"));
    } catch (const Error &) {
      rejected = true;
    }
    QVERIFY(rejected);
    // PNG dimensions are inspected before the decoder allocates a pixel buffer.
    QByteArray encoded;
    QBuffer buffer(&encoded);
    buffer.open(QIODevice::WriteOnly);
    QVERIFY(image.save(&buffer, "PNG"));
    encoded[16] = 0;
    encoded[17] = 0;
    encoded[18] = char(0x20);
    encoded[19] = 1;
    std::uint32_t crc = 0xffffffffU;
    for (int i = 12; i < 29; ++i) {
      crc ^= static_cast<unsigned char>(encoded[i]);
      for (int bit = 0; bit < 8; ++bit) {
        crc = (crc >> 1) ^ ((crc & 1) ? 0xedb88320U : 0);
      }
    }
    crc ^= 0xffffffffU;
    for (int i = 0; i < 4; ++i) {
      encoded[29 + i] = char((crc >> (24 - i * 8)) & 255);
    }
    rejected = false;
    try {
      prepare(encoded);
    } catch (const Error &error) {
      rejected = error.code == "resource_limit";
    }
    QVERIFY(rejected);
  }
  void mailboxReplacesOnlyPresentation() {
    FrameMailbox box;
    schema::NativeFrame3D first;
    first.tick = 1;
    box.publishTyped(first);
    auto old = box.latestTyped();
    schema::NativeFrame3D second;
    second.tick = 2;
    box.publishTyped(second);
    QCOMPARE(std::get<schema::NativeFrame3D>(*old).tick, std::int64_t(1));
    QCOMPARE(std::get<schema::NativeFrame3D>(*box.latestTyped()).tick, std::int64_t(2));
  }
  void hudLayoutAndHitTesting() {
    const auto doc = schema::NativeGameDocument{
        schema::fromJson_NativeGame3dDocument({{"hud", Json::array({{{"id", "go"},
                                                                     {"kind", "button"},
                                                                     {"bounds", {.1, .2, .4, .2}},
                                                                     {"text", "Score {score}"},
                                                                     {"action", "jump"}}})}})};
    GameViewport item;
    item.setSize({640, 480});
    item.setDocumentTyped(doc);
    QVERIFY(item.actionAt({100, 120}).has_value());
    QCOMPARE(QString::fromStdString(*item.actionAt({100, 120})), QString("jump"));
    QVERIFY(!item.actionAt({0, 0}));
    schema::NativeFrame3D hudFrame;
    hudFrame.score = 4.0;
    auto image = paintHudTyped(doc, hudFrame, QSize(640, 480));
    QVERIFY(image.pixelColor(100, 120).alpha() > 0);
    QVERIFY(image.pixelColor(0, 0).alpha() == 0);
  }
  void prepareImagesTyped2dAnd3dManifests() {
    QTemporaryDir directory;
    QVERIFY(directory.isValid());
    const auto writeAsset = [&](const QString &name, const QByteArray &data) {
      QFile file(directory.filePath(name));
      if (!file.open(QIODevice::WriteOnly) || file.write(data) != data.size()) {
        throw std::runtime_error("Fixture write failed");
      }
      file.close();
      const std::vector<std::uint8_t> bytes(data.begin(), data.end());
      return assetDigest(bytes);
    };

    QImage image(2, 2, QImage::Format_RGBA8888);
    image.fill(Qt::green);
    QByteArray pngBytes;
    {
      QBuffer buffer(&pngBytes);
      buffer.open(QIODevice::WriteOnly);
      QVERIFY(image.save(&buffer, "PNG"));
    }
    QByteArray jpegBytes;
    {
      QBuffer buffer(&jpegBytes);
      buffer.open(QIODevice::WriteOnly);
      QVERIFY(image.save(&buffer, "JPEG"));
    }
    const auto pngDigest = writeAsset("sprite.png", pngBytes);
    const auto jpegDigest = writeAsset("bg.jpg", jpegBytes);
    const QByteArray audioBytes("RIFF0000WAVE");
    const auto audioDigest = writeAsset("sfx.wav", audioBytes);
    const QByteArray svgBytes("<svg xmlns='http://www.w3.org/2000/svg' width='1' height='1'/>");
    const auto svgDigest = writeAsset("bad.svg", svgBytes);

    std::vector<AssetManifestEntry> rawManifest = {
        AssetManifestEntry{.id = "sprite",
                           .kind = "image",
                           .path = "sprite.png",
                           .digest = pngDigest,
                           .size = static_cast<std::size_t>(pngBytes.size())},
        AssetManifestEntry{.id = "bg",
                           .kind = "image",
                           .path = "bg.jpg",
                           .digest = jpegDigest,
                           .size = static_cast<std::size_t>(jpegBytes.size())},
        AssetManifestEntry{.id = "sfx",
                           .kind = "audio",
                           .path = "sfx.wav",
                           .digest = audioDigest,
                           .size = static_cast<std::size_t>(audioBytes.size())},
        AssetManifestEntry{.id = "bad",
                           .kind = "image",
                           .path = "bad.svg",
                           .digest = svgDigest,
                           .size = static_cast<std::size_t>(svgBytes.size())}};
    PreparedAssets assets(directory.path().toStdString(), rawManifest);

    // 2D typed manifest overload (skips non-image assets, validates valid trim).
    schema::NativeGame2dAsset spriteAsset;
    spriteAsset.id = "sprite";
    spriteAsset.kind = schema::NativeGameAssetKind::Image;
    spriteAsset.path = "sprite.png";
    spriteAsset.size = pngBytes.size();
    spriteAsset.digest = pngDigest;
    spriteAsset.trim =
        schema::NativeGame2dAssetTrim{.sourceWidth = 4, .sourceHeight = 4, .x = 1, .y = 1};

    schema::NativeGame2dAsset bgAsset;
    bgAsset.id = "bg";
    bgAsset.kind = schema::NativeGameAssetKind::Image;
    bgAsset.path = "bg.jpg";
    bgAsset.size = jpegBytes.size();
    bgAsset.digest = jpegDigest;

    schema::NativeGame2dAsset audioAsset;
    audioAsset.id = "sfx";
    audioAsset.kind = schema::NativeGameAssetKind::Audio;
    audioAsset.path = "sfx.wav";
    audioAsset.size = audioBytes.size();
    audioAsset.digest = audioDigest;

    const std::vector<schema::NativeGame2dAsset> manifest2d = {spriteAsset, bgAsset, audioAsset};
    const auto images2d = prepareImagesTyped(assets, manifest2d);
    QCOMPARE(images2d.size(), std::size_t(2));
    QCOMPARE(images2d.at("sprite").size(), QSize(2, 2));
    QCOMPARE(images2d.at("sprite").format(), QImage::Format_RGBA8888_Premultiplied);
    QCOMPARE(images2d.at("bg").size(), QSize(2, 2));
    QVERIFY(!images2d.contains("sfx"));

    // Invalid trim exceeding source canvas is rejected.
    spriteAsset.trim =
        schema::NativeGame2dAssetTrim{.sourceWidth = 2, .sourceHeight = 2, .x = 1, .y = 0};
    bool trimRejected = false;
    try {
      const std::vector<schema::NativeGame2dAsset> badTrim = {spriteAsset};
      (void)prepareImagesTyped(assets, badTrim);
    } catch (const Error &error) {
      trimRejected = error.code == "asset";
    }
    QVERIFY(trimRejected);

    // Non-PNG/JPEG raster format is rejected.
    schema::NativeGame2dAsset svgAsset;
    svgAsset.id = "bad";
    svgAsset.kind = schema::NativeGameAssetKind::Image;
    svgAsset.path = "bad.svg";
    svgAsset.size = svgBytes.size();
    svgAsset.digest = svgDigest;
    bool svgRejected = false;
    try {
      const std::vector<schema::NativeGame2dAsset> badSvg = {svgAsset};
      (void)prepareImagesTyped(assets, badSvg);
    } catch (const Error &error) {
      svgRejected = error.code == "asset";
    }
    QVERIFY(svgRejected);

    // 3D typed manifest overload.
    schema::NativeGameAsset asset3dImage;
    asset3dImage.id = "sprite";
    asset3dImage.kind = schema::NativeGameAssetKind::Image;
    asset3dImage.path = "sprite.png";
    asset3dImage.size = pngBytes.size();
    asset3dImage.digest = pngDigest;

    schema::NativeGameAsset asset3dAudio;
    asset3dAudio.id = "sfx";
    asset3dAudio.kind = schema::NativeGameAssetKind::Audio;
    asset3dAudio.path = "sfx.wav";
    asset3dAudio.size = audioBytes.size();
    asset3dAudio.digest = audioDigest;

    const std::vector<schema::NativeGameAsset> manifest3d = {asset3dImage, asset3dAudio};
    const auto images3d = prepareImagesTyped(assets, manifest3d);
    QCOMPARE(images3d.size(), std::size_t(1));
    QCOMPARE(images3d.at("sprite").size(), QSize(2, 2));
  }
  void scene2dRenderTypedSpritesTilemapsBackgroundsAndLights() {
    QRhiNullInitParams nullParams;
    std::unique_ptr<QRhi> rhi(QRhi::create(QRhi::Null, &nullParams));
    QVERIFY(bool(rhi));

    std::unique_ptr<QRhiTexture> colorTex(
        rhi->newTexture(QRhiTexture::RGBA8, {64, 64}, 1, QRhiTexture::RenderTarget));
    QVERIFY(colorTex->create());
    QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
    std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
    std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
    target->setRenderPassDescriptor(pass.get());
    QVERIFY(target->create());

    QImage tex(2, 2, QImage::Format_RGBA8888_Premultiplied);
    tex.fill(Qt::white);
    auto images = std::make_shared<RenderImages>();
    images->emplace("atlas", tex);

    schema::NativeGame2dDocument doc;
    doc.schemaVersion = 5;
    doc.engine = "native-cpp-1";
    doc.dimension = "2d";
    doc.id = "typed2d";
    doc.title = "Typed 2D";
    doc.initialSceneId = "main";
    doc.camera2d = schema::NativeGame2dEntityCamera2d{.zoom = 1.0, .width = 8.0, .height = 6.0};

    schema::NativeGame2dAsset atlasAsset;
    atlasAsset.id = "atlas";
    atlasAsset.kind = schema::NativeGameAssetKind::Image;
    atlasAsset.sampling = schema::NativeGame2dAssetSampling::Linear;
    atlasAsset.pivot = schema::NativeGame2dAssetPivot{.x = 0.25, .y = 0.75};
    atlasAsset.trim =
        schema::NativeGame2dAssetTrim{.sourceWidth = 4, .sourceHeight = 4, .x = 1, .y = 1};
    doc.assets.push_back(atlasAsset);

    schema::NativeGame2dSceneBackgroundsItem bg;
    bg.id = "sky";
    bg.assetId = "atlas";
    bg.width = 4.0;
    bg.height = 4.0;
    bg.layer = -100;
    bg.parallax = {.x = 0.5, .y = 0.5};
    bg.scrollRate = {.x = 1.0, .y = 0.0};
    bg.mode = schema::NativeGame2dSceneBackgroundsItemMode::None;
    doc.backgrounds.push_back(bg);

    schema::NativeGame2dSceneLighting docLighting;
    docLighting.ambient = {.color = "#ffffff", .intensity = 0.25};
    docLighting.points.push_back(
        {.x = 0.0, .y = 0.0, .color = "#ff0000", .intensity = 1.0, .radius = 4.0, .falloff = 1.0});
    doc.lighting = docLighting;

    schema::NativeGameHudWidgetText hudText;
    hudText.kind = "text";
    hudText.id = "score";
    hudText.bounds = {0.05, 0.05, 0.3, 0.1};
    hudText.text = "T={tick} S={score} H={health}";
    schema::NativeGameHudWidgetButton hudButton;
    hudButton.kind = "button";
    hudButton.id = "act";
    hudButton.bounds = {0.1, 0.2, 0.2, 0.1};
    hudButton.text = "Go";
    hudButton.action = "go";
    doc.hud.push_back(hudText);
    doc.hud.push_back(hudButton);

    schema::NativeGame2dScene mainScene;
    mainScene.id = "main";
    doc.scenes.push_back(mainScene);

    schema::NativeGame2dScene overrideScene;
    overrideScene.id = "override";
    overrideScene.backgrounds = std::vector<schema::NativeGame2dSceneBackgroundsItem>{};
    schema::NativeGame2dSceneLighting overrideLighting;
    overrideLighting.ambient = {.color = "#102030", .intensity = 0.5};
    overrideScene.lighting = overrideLighting;
    doc.scenes.push_back(overrideScene);

    // Frame with parent/child hierarchy (no worldTransforms -> computed from local),
    // animator sprite, tilemap with 1 visible + 1 culled tile, culled sprite, and entity light2d.
    schema::NativeFrame2D frame;
    frame.tick = 4;
    frame.score = 12.0;
    frame.health = 80.0;
    frame.sceneId = "main";

    schema::NativeFrameEntity2D parent;
    parent.id = "parent";
    parent.transform = {.x = 1.0, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
    frame.entities.push_back(parent);

    schema::NativeFrameEntity2D child;
    child.id = "child";
    child.parentId = "parent";
    child.transform = {.x = 0.5, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
    schema::NativeGame2dEntitySprite childSprite;
    childSprite.assetId = "atlas";
    childSprite.width = 2.0;
    childSprite.height = 2.0;
    childSprite.layer = 1;
    childSprite.tint = "#00ff00";
    childSprite.opacity = 0.75;
    childSprite.blend = schema::NativeGame2dEntitySpriteBlend::Additive;
    child.sprite = childSprite;
    schema::NativeGame2dEntityAnimator anim;
    anim.frames = {{.x = 0, .y = 0, .width = 1, .height = 1},
                   {.x = 1, .y = 0, .width = 1, .height = 1}};
    anim.ticksPerFrame = 2;
    anim.loop = true;
    child.animator = anim;
    child.light2d = schema::NativeGame2dEntityLight2d{
        .color = "#00ff88",
        .intensity = 1.5,
        .radius = 3.0,
        .falloff = 1.0,
        .offset = schema::NativeGame2dEntityBody2dVelocity{.x = 0.25, .y = -0.25}};
    frame.entities.push_back(child);

    schema::NativeFrameEntity2D tilemapEntity;
    tilemapEntity.id = "tiles";
    schema::NativeGame2dEntityTilemap tilemap;
    tilemap.assetId = "atlas";
    tilemap.layer = 0;
    tilemap.tiles.push_back(
        {.x = 0.0,
         .y = 0.0,
         .width = 2.0,
         .height = 2.0,
         .frame = schema::NativeGame2dEntitySpriteFrame{.x = 0, .y = 0, .width = 1, .height = 1}});
    tilemap.tiles.push_back({.x = 5000.0, .y = 0.0, .width = 1.0, .height = 1.0});
    tilemapEntity.tilemap = tilemap;
    frame.entities.push_back(tilemapEntity);

    schema::NativeFrameEntity2D farSprite;
    farSprite.id = "far";
    farSprite.transform = {.x = 1000.0, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
    schema::NativeGame2dEntitySprite farVis;
    farVis.assetId = "atlas";
    farVis.width = 1.0;
    farVis.height = 1.0;
    farSprite.sprite = farVis;
    frame.entities.push_back(farSprite);

    Scene2D scene2d;
    const auto runRender = [&](const schema::NativeGame2dDocument &d,
                               const schema::NativeFrame2D &f, RenderReport &out) {
      QRhiCommandBuffer *cb = nullptr;
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      out = scene2d.renderTyped(rhi.get(), cb, target.get(), d, f, images);
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
    };

    // 1 bg (mode=None) + 1 child sprite + 1 visible tile + 1 HUD = 4 draw calls.
    // 2 rendered entities (child + tilemapEntity; farSprite is culled, parent has no visual).
    // 1 static point light + 1 entity light = 2 point lights.
    RenderReport report;
    runRender(doc, frame, report);
    QCOMPARE(report.dimension, std::string("2d"));
    QCOMPARE(report.tick, std::uint64_t(4));
    QCOMPARE(report.drawCalls, std::size_t(4));
    QCOMPARE(report.entitiesRendered, std::size_t(2));
    QCOMPARE(report.vertices.value_or(0), std::size_t(24));
    QCOMPARE(report.pointLights.value_or(0), std::size_t(2));
    QCOMPARE(report.preparedImages.value_or(0), std::size_t(1));

    // Scene override suppresses document backgrounds and replaces static point lights.
    auto overrideFrame = frame;
    overrideFrame.sceneId = "override";
    RenderReport overrideReport;
    runRender(doc, overrideFrame, overrideReport);
    // 0 bg + 1 child sprite + 1 visible tile + 1 HUD = 3 draw calls; only 1 entity light.
    QCOMPARE(overrideReport.drawCalls, std::size_t(3));
    QCOMPARE(overrideReport.entitiesRendered, std::size_t(2));
    QCOMPARE(overrideReport.pointLights.value_or(0), std::size_t(1));

    // Repeating and mirrored backgrounds generate tiled draw calls; explicit camera &
    // worldTransforms work.
    {
      auto tiledDoc = doc;
      tiledDoc.backgrounds[0].mode = schema::NativeGame2dSceneBackgroundsItemMode::Mirror;
      tiledDoc.backgrounds[0].sampling = schema::NativeGame2dSceneBackgroundsItemSampling::Nearest;
      auto explicitFrame = frame;
      explicitFrame.camera =
          schema::NativeFrame2DCamera{.zoom = 2.0, .width = 8.0, .height = 6.0, .x = 1.0, .y = 0.0};
      explicitFrame.worldTransforms["parent"] = {.x = 1.0, .y = 0.0};
      explicitFrame.worldTransforms["child"] = {.x = 1.5, .y = 0.0};
      explicitFrame.worldTransforms["tiles"] = {.x = 0.0, .y = 0.0};
      explicitFrame.worldTransforms["far"] = {.x = 1000.0, .y = 0.0};
      explicitFrame.authoredOrder["parent"] = 128;
      explicitFrame.authoredOrder["child"] = 129;
      explicitFrame.authoredOrder["tiles"] = 130;
      explicitFrame.authoredOrder["far"] = 131;
      RenderReport tiledReport;
      runRender(tiledDoc, explicitFrame, tiledReport);
      // Mirror mode covers camera with multiple repeated background quads batched
      // into 1 draw call (1 batched mirror bg + 1 tilemap + 1 additive sprite + 1 HUD = 4).
      QCOMPARE(tiledReport.drawCalls, std::size_t(4));
      QVERIFY(tiledReport.vertices.value_or(0) > std::size_t(24));
      QCOMPARE(tiledReport.entitiesRendered, std::size_t(2));
    }

    // Entity lights are capped at 32 total slots when static + entity lights exceed 32.
    auto cappedDoc = doc;
    cappedDoc.lighting->points.clear();
    for (int i = 0; i < 31; ++i) {
      cappedDoc.lighting->points.push_back({.x = 0.0,
                                            .y = 0.0,
                                            .color = "#ffffff",
                                            .intensity = 0.1,
                                            .radius = 1.0,
                                            .falloff = 1.0});
    }
    auto cappedFrame = frame;
    schema::NativeFrameEntity2D secondLight;
    secondLight.id = "light2";
    secondLight.transform = {.x = 50.0, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
    secondLight.light2d = schema::NativeGame2dEntityLight2d{
        .color = "#0000ff", .intensity = 1.0, .radius = 5.0, .falloff = 1.0};
    cappedFrame.entities.push_back(secondLight);
    RenderReport cappedReport;
    runRender(cappedDoc, cappedFrame, cappedReport);
    QCOMPARE(cappedReport.pointLights.value_or(0), std::size_t(32));

    // Error paths: out-of-bounds atlas frame, unprepared image, parent cycle, missing parent, and
    // >32 static point lights.
    {
      auto missingImgFrame = frame;
      missingImgFrame.entities[1].sprite->assetId = "missing";
      QRhiCommandBuffer *cb = nullptr;
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      bool caught = false;
      try {
        (void)scene2d.renderTyped(rhi.get(), cb, target.get(), doc, missingImgFrame, images);
      } catch (const Error &error) {
        caught = error.code == "asset";
      }
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      QVERIFY(caught);
    }
    {
      auto missingParentFrame = frame;
      missingParentFrame.entities[1].parentId = "nonexistent";
      QRhiCommandBuffer *cb = nullptr;
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      bool caught = false;
      try {
        (void)scene2d.renderTyped(rhi.get(), cb, target.get(), doc, missingParentFrame, images);
      } catch (const Error &error) {
        caught = error.code == "render";
      }
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      QVERIFY(caught);
    }
    {
      auto badFrame = frame;
      badFrame.entities[1].sprite->frame =
          schema::NativeGame2dEntitySpriteFrame{.x = 1, .y = 0, .width = 4, .height = 1};
      QRhiCommandBuffer *cb = nullptr;
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      bool caught = false;
      try {
        (void)scene2d.renderTyped(rhi.get(), cb, target.get(), doc, badFrame, images);
      } catch (const Error &error) {
        caught = error.code == "asset";
      }
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      QVERIFY(caught);
    }
    {
      auto cycleFrame = frame;
      cycleFrame.entities[0].parentId = "child";
      QRhiCommandBuffer *cb = nullptr;
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      bool caught = false;
      try {
        (void)scene2d.renderTyped(rhi.get(), cb, target.get(), doc, cycleFrame, images);
      } catch (const Error &error) {
        caught = error.code == "render";
      }
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      QVERIFY(caught);
    }
    {
      auto tooManyLights = doc;
      tooManyLights.lighting->points.clear();
      for (int i = 0; i < 33; ++i) {
        tooManyLights.lighting->points.push_back({.x = 0.0,
                                                  .y = 0.0,
                                                  .color = "#ffffff",
                                                  .intensity = 1.0,
                                                  .radius = 1.0,
                                                  .falloff = 1.0});
      }
      QRhiCommandBuffer *cb = nullptr;
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      bool caught = false;
      try {
        (void)scene2d.renderTyped(rhi.get(), cb, target.get(), tooManyLights, frame, images);
      } catch (const Error &error) {
        caught = error.code == "resource_limit";
      }
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      QVERIFY(caught);
    }

    // Partial editor frame decoded at test boundary (omits sceneId, camera, worldTransforms).
    {
      Json docJson = {{"schemaVersion", 5},
                      {"engine", "native-cpp-1"},
                      {"dimension", "2d"},
                      {"id", "legacy"},
                      {"title", "Legacy"},
                      {"initialSceneId", "main"},
                      {"camera2d", {{"width", 8}, {"height", 6}, {"zoom", 1}}},
                      {"assets", Json::array({{{"id", "atlas"}, {"kind", "image"}}})},
                      {"scenes", Json::array({{{"id", "main"}, {"entities", Json::array()}}})}};
      Json partialFrameJson = {
          {"tick", 2},
          {"entities",
           Json::array({{{"id", "s1"},
                         {"transform", {{"x", 0}, {"y", 0}}},
                         {"sprite", {{"assetId", "atlas"}, {"width", 2}, {"height", 2}}}}})}};
      const auto decodedDoc = schema::fromJson_NativeGame2dDocument(docJson);
      const auto decodedFrame = schema::fromJson_NativeFrame2D(partialFrameJson);
      QRhiCommandBuffer *cb = nullptr;
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      const RenderReport partialReport =
          scene2d.renderTyped(rhi.get(), cb, target.get(), decodedDoc, decodedFrame, images);
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      const Json reportJson = boundary::renderReportToJson(partialReport);
      QCOMPARE(reportJson.at("vertices").get<std::size_t>(), std::size_t(6));
      QCOMPARE(reportJson.at("drawCalls").get<std::size_t>(), std::size_t(1));
      QCOMPARE(reportJson.at("pointLights").get<std::size_t>(), std::size_t(0));
      QCOMPARE(reportJson.at("preparedImages").get<std::size_t>(), std::size_t(1));
    }
  }
  void scene3dRetainsHiddenDynamicMeshAndReportsGgxSamples() {
    initializePbrShaders();
    QRhiNullInitParams nullParams;
    std::unique_ptr<QRhi> rhi(QRhi::create(QRhi::Null, &nullParams));
    QVERIFY(bool(rhi));

    std::unique_ptr<QRhiTexture> colorTex(
        rhi->newTexture(QRhiTexture::RGBA8, {64, 64}, 1, QRhiTexture::RenderTarget));
    QVERIFY(colorTex->create());
    QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
    std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
    std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
    target->setRenderPassDescriptor(pass.get());
    QVERIFY(target->create());

    // Build a >kMaxGpuJoints (129-joint) skinned rig so it exercises the
    // graceful CPU-skinning dynamic-mesh fallback and tests dynamic cache
    // retention, scene/revision eviction, and the 256-entry LRU cap.
    auto skinnedModel = std::make_shared<PreparedModel>();
    constexpr std::size_t kFallbackJointCount = 129;
    ModelPrimitive prim;
    for (const auto &pos : std::array<std::array<float, 3>, 3>{
             {{0.0f, 0.0f, 0.0f}, {1.0f, 0.0f, 0.0f}, {0.0f, 1.0f, 0.0f}}}) {
      ModelVertex v;
      v.position = pos;
      v.normal = {0.0f, 0.0f, 1.0f};
      v.joints = {0, 0, 0, 0};
      v.weights = {1.0f, 0.0f, 0.0f, 0.0f};
      prim.vertices.push_back(v);
    }
    prim.indices = {0, 1, 2};
    skinnedModel->meshes = {{prim}};
    ModelSkin skin;
    for (std::size_t j = 0; j < kFallbackJointCount; ++j) {
      ModelNode node;
      node.local = identityMatrix();
      if (j == 0) {
        node.mesh = 0;
        node.skin = 0;
      }
      skinnedModel->nodes.push_back(node);
      skin.joints.push_back(static_cast<int>(j));
      skin.inverseBind.push_back(identityMatrix());
    }
    skinnedModel->roots = {0};
    skinnedModel->skins.push_back(std::move(skin));

    auto models = std::make_shared<SceneModels3D>();
    (*models)["hero-model"] = skinnedModel;
    auto images = std::make_shared<RenderImages>();
    auto fonts = std::make_shared<RenderFonts>();

    schema::NativeGame3dDocument doc;
    doc.schemaVersion = 5;
    doc.engine = "native-cpp-1";
    doc.dimension = "3d";
    doc.id = "dynamic-cache-doc";
    doc.title = "Dynamic Cache Test";
    doc.revision = 1;
    doc.initialSceneId = "main";

    schema::NativeGameEnvironment3D env;
    env.background = "#000000";
    env.ambient.color = "#ffffff";
    env.ambient.intensity = 1.0;
    env.sky = schema::NativeGameEnvironment3DSkyProcedural{
        .kind = "procedural", .turbidity = 2.0, .rayleigh = 1.0, .groundColor = "#202020"};
    env.shadows.enabled = false;
    env.postProcessing.enabled = true;
    env.postProcessing.toneMapping = "agx";
    env.postProcessing.antialias = "smaa";
    env.postProcessing.exposure = 1.0;

    auto makeSkinnedEntity = [](const std::string &id) {
      schema::NativeFrameEntity3D entity;
      entity.id = id;
      schema::NativeFrameEntity3DVisualModel vis;
      vis.kind = "model";
      vis.assetId = "hero-model";
      entity.visual = vis;
      return entity;
    };

    schema::NativeFrame3D frame;
    frame.dimension = "3d";
    frame.tick = 1;
    frame.generation = 1;
    frame.sceneId = "main";
    frame.environment = env;
    schema::NativeGameFixedCamera cam;
    cam.position = {0.0, 0.0, 5.0};
    cam.target = {0.0, 0.0, 0.0};
    cam.near = 0.1;
    cam.far = 50.0;
    frame.camera = cam;
    frame.entities = {makeSkinnedEntity("hero")};

    Scene3D scene3d;
    const auto renderFrame = [&](const schema::NativeGame3dDocument &d,
                                 const schema::NativeFrame3D &f) {
      QRhiCommandBuffer *cb = nullptr;
      const auto began = rhi->beginOffscreenFrame(&cb);
      if (began != QRhi::FrameOpSuccess) {
        throw Error("render", "beginOffscreenFrame failed");
      }
      const RenderReport r =
          scene3d.renderTyped(rhi.get(), cb, target.get(), d, f, models, images, fonts);
      const auto ended = rhi->endOffscreenFrame();
      if (ended != QRhi::FrameOpSuccess) {
        throw Error("render", "endOffscreenFrame failed");
      }
      return r;
    };

    // Frame 1: skinned entity visible -> allocates 1 dynamic mesh and reports Sky3D::GgxSamples.
    const RenderReport r1 = renderFrame(doc, frame);
    QCOMPARE(r1.entitiesRendered, std::size_t(1));
    QCOMPARE(r1.sceneMeshCount.value_or(0), std::size_t(1));
    const std::size_t heroBytes = r1.meshBytes.value_or(0);
    QVERIFY(heroBytes > 0);
    QCOMPARE(r1.dynamicMeshAllocations.value_or(0), std::size_t(1));
    const Json boundary1 = boundary::renderReportToBoundaryJson(r1);
    QCOMPARE(boundary1.at("sky").at("ggxSamples").get<int>(), Sky3D::GgxSamples);
    QCOMPARE(boundary1.at("sky").at("maxMip").get<int>(), Sky3D::MaxMip);

    // Frame 2: hide entity for a frame -> cached dynamic mesh must be retained.
    frame.tick = 2;
    frame.entities.clear();
    const RenderReport r2 = renderFrame(doc, frame);
    QCOMPARE(r2.entitiesRendered, std::size_t(0));
    QCOMPARE(r2.sceneMeshCount.value_or(0), std::size_t(1));
    QCOMPARE(r2.meshBytes.value_or(0), heroBytes);
    QCOMPARE(r2.dynamicMeshAllocations.value_or(0), std::size_t(1));

    // Frame 3: re-show entity -> reuses cached entry with zero new allocations.
    frame.tick = 3;
    frame.entities = {makeSkinnedEntity("hero")};
    const RenderReport r3 = renderFrame(doc, frame);
    QCOMPARE(r3.entitiesRendered, std::size_t(1));
    QCOMPARE(r3.sceneMeshCount.value_or(0), std::size_t(1));
    QCOMPARE(r3.meshBytes.value_or(0), heroBytes);
    QCOMPARE(r3.dynamicMeshAllocations.value_or(0), std::size_t(1));

    // Frame 4: scene change -> evicts stale dynamic meshes from the old scene.
    frame.tick = 4;
    frame.sceneId = "level-2";
    frame.entities.clear();
    const RenderReport r4 = renderFrame(doc, frame);
    QCOMPARE(r4.sceneMeshCount.value_or(1), std::size_t(0));
    QCOMPARE(r4.meshBytes.value_or(1), std::size_t(0));

    // Frame 5: document revision change -> also evicts dynamic meshes.
    frame.tick = 5;
    frame.entities = {makeSkinnedEntity("hero")};
    const RenderReport r5 = renderFrame(doc, frame);
    QCOMPARE(r5.sceneMeshCount.value_or(0), std::size_t(1));
    QCOMPARE(r5.dynamicMeshAllocations.value_or(0), std::size_t(2));

    doc.revision = 2;
    frame.tick = 6;
    frame.entities.clear();
    const RenderReport r6 = renderFrame(doc, frame);
    QCOMPARE(r6.sceneMeshCount.value_or(1), std::size_t(0));
    QCOMPARE(r6.meshBytes.value_or(1), std::size_t(0));

    // Cap breach: creating >256 distinct dynamic meshes across frames evicts
    // least-recently-used hidden entries while keeping recent ones cached.
    std::size_t allocsBeforeLru = r6.dynamicMeshAllocations.value_or(0);
    for (int i = 0; i < 260; ++i) {
      frame.tick = 10 + i;
      frame.entities = {makeSkinnedEntity("mob-" + std::to_string(i))};
      const RenderReport r = renderFrame(doc, frame);
      QVERIFY(r.sceneMeshCount.value_or(257) <= std::size_t(256));
    }
    const std::size_t allocsAfterCap = allocsBeforeLru + 260;

    // Most recently used entry ("mob-259") must still be cached (hit).
    frame.tick = 300;
    frame.entities = {makeSkinnedEntity("mob-259")};
    const RenderReport hitReport = renderFrame(doc, frame);
    QCOMPARE(hitReport.dynamicMeshAllocations.value_or(0), allocsAfterCap);

    // Oldest evicted entry ("mob-0") must re-allocate (miss).
    frame.tick = 301;
    frame.entities = {makeSkinnedEntity("mob-0")};
    const RenderReport missReport = renderFrame(doc, frame);
    QCOMPARE(missReport.dynamicMeshAllocations.value_or(0), allocsAfterCap + 1);
  }

  void scene3dModularShadowAndForwardPassParity() {
    initializePbrShaders();
    QRhiNullInitParams nullParams;
    std::unique_ptr<QRhi> rhi(QRhi::create(QRhi::Null, &nullParams));
    QVERIFY(bool(rhi));

    std::unique_ptr<QRhiTexture> colorTex(
        rhi->newTexture(QRhiTexture::RGBA8, {128, 128}, 1, QRhiTexture::RenderTarget));
    QVERIFY(colorTex->create());
    QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
    std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
    std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
    target->setRenderPassDescriptor(pass.get());
    QVERIFY(target->create());

    auto models = std::make_shared<SceneModels3D>();
    auto images = std::make_shared<RenderImages>();
    auto fonts = std::make_shared<RenderFonts>();

    schema::NativeGame3dDocument doc;
    doc.schemaVersion = 5;
    doc.engine = "native-cpp-1";
    doc.dimension = "3d";
    doc.id = "modular-pass-doc";
    doc.title = "Modular Pass Parity";
    doc.revision = 1;
    doc.initialSceneId = "main";

    schema::NativeGameEnvironment3D env;
    env.background = "#101820";
    env.ambient.color = "#ffffff";
    env.ambient.intensity = 0.5;
    env.shadows.enabled = true;
    env.shadows.mapSize = int64_t(512);
    env.shadows.extent = 15.0;
    schema::NativeGameEnvironment3DShadowsCascades cascades;
    cascades.count = 2;
    cascades.split = 0.5;
    cascades.maxDistance = 30.0;
    env.shadows.cascades = cascades;
    env.postProcessing.enabled = true;
    env.postProcessing.toneMapping = "agx";
    env.postProcessing.antialias = "smaa";
    env.postProcessing.exposure = 1.0;

    schema::NativeFrame3D frame;
    frame.dimension = "3d";
    frame.tick = 1;
    frame.generation = 1;
    frame.sceneId = "main";
    frame.environment = env;
    schema::NativeGameFixedCamera cam;
    cam.position = {0.0, 2.0, 8.0};
    cam.target = {0.0, 0.0, 0.0};
    cam.fov = 45.0;
    cam.near = 0.1;
    cam.far = 100.0;
    frame.camera = cam;

    schema::NativeFrameEntity3D sun;
    sun.id = "sun";
    sun.transform.position = {0.0, 10.0, 5.0};
    schema::NativeGameLight3DDirectional dirLight;
    dirLight.kind = "directional";
    dirLight.color = "#ffffff";
    dirLight.intensity = 2.0;
    dirLight.castShadow = true;
    sun.light3d = dirLight;

    schema::NativeFrameEntity3D lamp;
    lamp.id = "lamp";
    lamp.transform.position = {2.0, 2.0, 2.0};
    schema::NativeGameLight3DPoint pointLight;
    pointLight.kind = "point";
    pointLight.color = "#ffcc88";
    pointLight.intensity = 3.0;
    pointLight.range = 10.0;
    pointLight.decay = 2.0;
    pointLight.castShadow = false;
    lamp.light3d = pointLight;

    schema::NativeFrameEntity3D opaqueBox;
    opaqueBox.id = "opaque-box";
    opaqueBox.transform.position = {-1.0, 0.0, 0.0};
    schema::NativeGameVisualPrimitive opaqueVis;
    opaqueVis.kind = "primitive";
    opaqueVis.shape = schema::NativeGameVisualPrimitiveShape::Box;
    opaqueVis.size = {1.0, 1.0, 1.0};
    opaqueBox.visual = opaqueVis;

    schema::NativeFrameEntity3D glassBox;
    glassBox.id = "glass-box";
    glassBox.transform.position = {1.0, 0.0, 0.0};
    schema::NativeGameVisualPrimitive glassVis;
    glassVis.kind = "primitive";
    glassVis.shape = schema::NativeGameVisualPrimitiveShape::Box;
    glassVis.size = {1.0, 1.0, 1.0};
    schema::NativeGameMaterial3D glassMat;
    glassMat.color = "#88ccff";
    glassMat.opacity = 0.5;
    glassMat.alphaMode = schema::NativeGameMaterial3DAlphaMode::Blend;
    glassVis.material = glassMat;
    glassBox.visual = glassVis;

    frame.entities = {sun, lamp, opaqueBox, glassBox};

    Scene3D scene3d;
    QCOMPARE(scene3d.entityPickingEnabled(), false);

    QRhiCommandBuffer *cb = nullptr;
    QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
    const RenderReport report =
        scene3d.renderTyped(rhi.get(), cb, target.get(), doc, frame, models, images, fonts);
    QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);

    QCOMPARE(report.dimension, std::string("3d"));
    QCOMPARE(report.entitiesRendered, std::size_t(2));
    QCOMPARE(report.drawCalls, std::size_t(2));
    QCOMPARE(report.lights.value_or(0), 2);
    QCOMPARE(report.shadowLayers.value_or(0), std::size_t(2));
    QCOMPARE(report.shadowDrawCalls.value_or(0), std::size_t(4));
    QVERIFY(report.shadowTriangles.value_or(0) > 0);
    QVERIFY(report.shadowTextureBytes.value_or(0) > 0);
    QVERIFY(report.scenePipelineCount.value_or(0) >= 3);
    // Picking disabled by default -> no readback data produced.
    QVERIFY(!scene3d.pickEntityId(64, 64).has_value());
  }

  void scene3dGpuEntityPickingR32Uint() {
    initializePbrShaders();
    const auto runPickingOnBackend = [&](QRhi *rhi) {
      constexpr int width = 256;
      constexpr int height = 192;
      const QSize viewportSize(width, height);

      std::unique_ptr<QRhiTexture> colorTex(
          rhi->newTexture(QRhiTexture::RGBA8, viewportSize, 1, QRhiTexture::RenderTarget));
      QVERIFY(colorTex->create());
      QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
      std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
      std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
      target->setRenderPassDescriptor(pass.get());
      QVERIFY(target->create());

      auto models = std::make_shared<SceneModels3D>();
      auto images = std::make_shared<RenderImages>();
      auto fonts = std::make_shared<RenderFonts>();

      schema::NativeGame3dDocument doc;
      doc.schemaVersion = 5;
      doc.engine = "native-cpp-1";
      doc.dimension = "3d";
      doc.id = "gpu-picking-doc";
      doc.title = "GPU Picking Test";
      doc.revision = 1;
      doc.initialSceneId = "main";

      schema::NativeGameEnvironment3D env;
      env.background = "#000000";
      env.ambient.color = "#ffffff";
      env.ambient.intensity = 1.0;
      env.shadows.enabled = false;
      env.postProcessing.enabled = true;
      env.postProcessing.toneMapping = "agx";
      env.postProcessing.antialias = "smaa";
      env.postProcessing.exposure = 1.0;

      schema::NativeGameFixedCamera cam;
      cam.position = {0.0, 0.0, 8.0};
      cam.target = {0.0, 0.0, 0.0};
      cam.fov = 45.0;
      cam.near = 0.1;
      cam.far = 100.0;

      auto makeBoxEntity = [](const std::string &id, double x, double y, double z) {
        schema::NativeFrameEntity3D entity;
        entity.id = id;
        entity.transform.position = {x, y, z};
        schema::NativeGameVisualPrimitive vis;
        vis.kind = "primitive";
        vis.shape = schema::NativeGameVisualPrimitiveShape::Box;
        vis.size = {1.4, 1.4, 1.4};
        entity.visual = vis;
        return entity;
      };

      schema::NativeFrame3D frame;
      frame.dimension = "3d";
      frame.tick = 1;
      frame.generation = 1;
      frame.sceneId = "main";
      frame.environment = env;
      frame.camera = cam;
      // Two entities side-by-side plus an upper marker to verify Y orientation.
      frame.entities = {makeBoxEntity("crate-left", -2.2, 0.0, 0.0),
                        makeBoxEntity("pillar-right", 2.2, 0.0, 0.0),
                        makeBoxEntity("top-marker", 0.0, 2.0, 0.0)};

      // Project world points to top-left viewport pixel coordinates.
      QMatrix4x4 view, projection;
      view.lookAt(QVector3D(0.0F, 0.0F, 8.0F), QVector3D(0.0F, 0.0F, 0.0F),
                  QVector3D(0.0F, 1.0F, 0.0F));
      projection.perspective(45.0F, float(width) / float(height), 0.1F, 100.0F);
      const QMatrix4x4 vp = projection * view;
      const auto projectToTopLeftPixel = [&](QVector3D worldPos) -> QPoint {
        const QVector4D clip = vp * QVector4D(worldPos, 1.0F);
        const float ndcX = clip.x() / clip.w();
        const float ndcY = clip.y() / clip.w();
        const int px = static_cast<int>((ndcX * 0.5F + 0.5F) * float(width));
        const int py = static_cast<int>((0.5F - ndcY * 0.5F) * float(height));
        return QPoint(px, py);
      };

      const QPoint leftPx = projectToTopLeftPixel({-2.2F, 0.0F, 0.0F});
      const QPoint rightPx = projectToTopLeftPixel({2.2F, 0.0F, 0.0F});
      const QPoint topPx = projectToTopLeftPixel({0.0F, 2.0F, 0.0F});
      const QPoint skyBottomCenter(width / 2, height - 10);
      const QPoint skyCorner(2, 2);

      // 1) Opt-in Prepass3D integrated into Scene3D::renderTyped().
      Scene3D scene3d;
      scene3d.setEntityPickingEnabled(true);
      QCOMPARE(scene3d.entityPickingEnabled(), true);
      {
        QRhiCommandBuffer *cb = nullptr;
        QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
        const RenderReport report =
            scene3d.renderTyped(rhi, cb, target.get(), doc, frame, models, images, fonts);
        QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
        rhi->finish();
        QCOMPARE(report.entitiesRendered, std::size_t(3));
      }

      const auto hitLeft = scene3d.pickEntityId(leftPx.x(), leftPx.y());
      QVERIFY(hitLeft.has_value());
      QCOMPARE(*hitLeft, std::string("crate-left"));

      const auto hitRight = scene3d.pickEntityId(rightPx.x(), rightPx.y());
      QVERIFY(hitRight.has_value());
      QCOMPARE(*hitRight, std::string("pillar-right"));

      const auto hitTop = scene3d.pickEntityId(topPx.x(), topPx.y());
      QVERIFY(hitTop.has_value());
      QCOMPARE(*hitTop, std::string("top-marker"));

      QVERIFY(!scene3d.pickEntityId(skyBottomCenter.x(), skyBottomCenter.y()).has_value());
      QVERIFY(!scene3d.pickEntityId(skyCorner.x(), skyCorner.y()).has_value());
      QVERIFY(!scene3d.pickEntityId(-1, 0).has_value());
      QVERIFY(!scene3d.pickEntityId(width, height).has_value());

      // 2) On-demand Scene3D::pickEntity() with depth occlusion check.
      frame.tick = 2;
      frame.entities.push_back(makeBoxEntity("occluder-front", -2.2, 0.0, 2.5));
      const auto hitOccluder =
          scene3d.pickEntity(rhi, viewportSize, doc, frame, models, images, leftPx.x(), leftPx.y());
      QVERIFY(hitOccluder.has_value());
      QCOMPARE(*hitOccluder, std::string("occluder-front"));

      const auto stillRight = scene3d.pickEntityId(rightPx.x(), rightPx.y());
      QVERIFY(stillRight.has_value());
      QCOMPARE(*stillRight, std::string("pillar-right"));

      const auto emptySky = scene3d.pickEntityId(skyBottomCenter.x(), skyBottomCenter.y());
      QVERIFY(!emptySky.has_value());
    };

    const int testedBackends = runOnGpuBackends(QRhi::Flags{}, runPickingOnBackend);
    if (QTest::currentTestFailed()) {
      return;
    }
    if (testedBackends == 0) {
      QSKIP("No real GPU QRhi backend available in this offscreen environment");
    }
  }

  void scene3dGpuSkinningForwardShadowAndPicking() {
    initializePbrShaders();
    const auto runSkinningOnBackend = [&](QRhi *rhi) {
      constexpr int width = 256;
      constexpr int height = 192;
      const QSize viewportSize(width, height);

      std::unique_ptr<QRhiTexture> colorTex(
          rhi->newTexture(QRhiTexture::RGBA8, viewportSize, 1,
                          QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
      QVERIFY(colorTex->create());
      QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
      std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
      std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
      target->setRenderPassDescriptor(pass.get());
      QVERIFY(target->create());

      // Build a 2-joint rigged quad centered at origin in bind pose:
      // joint 0 = root, joint 1 = moving bone translating from x = -2.0 at
      // t = 0.0 to x = +2.0 at t = 0.5 while rotating around Y so both
      // position and normal deform on the GPU.
      auto riggedModel = std::make_shared<PreparedModel>();
      ModelMaterial mat;
      mat.color = {0.95F, 0.2F, 0.15F, 1.0F};
      mat.emissive = {0.6F, 0.1F, 0.08F};
      mat.emissiveStrength = 1.0F;
      mat.metallic = 0.0F;
      mat.roughness = 0.5F;
      mat.doubleSided = true;
      riggedModel->materials.push_back(mat);

      ModelPrimitive prim;
      prim.material = 0;
      const std::array<std::array<float, 3>, 4> quadPos = {{
          {-0.8F, -0.8F, 0.0F},
          {0.8F, -0.8F, 0.0F},
          {0.8F, 0.8F, 0.0F},
          {-0.8F, 0.8F, 0.0F},
      }};
      for (const auto &pos : quadPos) {
        ModelVertex v;
        v.position = pos;
        v.normal = {0.0F, 0.0F, 1.0F};
        v.joints = {1, 0, 0, 0};
        v.weights = {1.0F, 0.0F, 0.0F, 0.0F};
        prim.vertices.push_back(v);
      }
      prim.indices = {0, 1, 2, 0, 2, 3};
      riggedModel->meshes = {{prim}};

      ModelNode rootNode;
      rootNode.local = identityMatrix();
      rootNode.children = {1};
      rootNode.mesh = 0;
      rootNode.skin = 0;

      ModelNode boneNode;
      boneNode.local = identityMatrix();

      riggedModel->nodes = {rootNode, boneNode};
      riggedModel->roots = {0};

      ModelSkin skin;
      skin.joints = {0, 1};
      skin.inverseBind = {identityMatrix(), identityMatrix()};
      riggedModel->skins.push_back(skin);

      ModelAnimation clip;
      clip.name = "slide_bend";
      clip.duration = 0.5F;
      AnimationChannel transCh;
      transCh.node = 1;
      transCh.path = "translation";
      transCh.interpolation = "LINEAR";
      transCh.times = {0.0F, 0.5F};
      transCh.values = {{-2.0F, 0.0F, 0.0F, 0.0F}, {2.0F, 0.0F, 0.0F, 0.0F}};
      clip.channels.push_back(transCh);

      AnimationChannel rotCh;
      rotCh.node = 1;
      rotCh.path = "rotation";
      rotCh.interpolation = "LINEAR";
      rotCh.times = {0.0F, 0.5F};
      // Slight yaw rotation (~20 deg) so normal transforms visibly without
      // turning edge-on to the camera.
      rotCh.values = {{0.0F, 0.0F, 0.0F, 1.0F}, {0.0F, 0.173648F, 0.0F, 0.984808F}};
      clip.channels.push_back(rotCh);
      riggedModel->animations.push_back(std::move(clip));

      auto models = std::make_shared<SceneModels3D>();
      (*models)["rigged-hero"] = riggedModel;
      auto images = std::make_shared<RenderImages>();
      auto fonts = std::make_shared<RenderFonts>();

      schema::NativeGame3dDocument doc;
      doc.schemaVersion = 5;
      doc.engine = "native-cpp-1";
      doc.dimension = "3d";
      doc.id = "gpu-skinning-doc";
      doc.title = "GPU Skinning Parity";
      doc.revision = 1;
      doc.initialSceneId = "main";

      schema::NativeGameEnvironment3D env;
      env.background = "#080c14";
      env.ambient.color = "#ffffff";
      env.ambient.intensity = 0.6;
      env.shadows.enabled = true;
      env.shadows.mapSize = int64_t(512);
      env.shadows.extent = 10.0;
      env.postProcessing.enabled = true;
      env.postProcessing.toneMapping = "agx";
      env.postProcessing.antialias = "smaa";
      env.postProcessing.exposure = 1.0;

      schema::NativeGameFixedCamera cam;
      cam.position = {0.0, 0.0, 8.0};
      cam.target = {0.0, 0.0, 0.0};
      cam.fov = 45.0;
      cam.near = 0.1;
      cam.far = 100.0;

      schema::NativeFrameEntity3D sun;
      sun.id = "sun";
      sun.transform.position = {0.0, 4.0, 6.0};
      // Pitch sun down slightly so the skinned hero casts an unoccluded shadow
      // below it onto the backdrop at y ~= -1.35.
      sun.transform.rotation = {-0.258819045, 0.0, 0.0, 0.965925826};
      schema::NativeGameLight3DDirectional dirLight;
      dirLight.kind = "directional";
      dirLight.color = "#ffffff";
      dirLight.intensity = 2.5;
      dirLight.castShadow = true;
      sun.light3d = dirLight;

      schema::NativeFrameEntity3D backdrop;
      backdrop.id = "backdrop";
      backdrop.transform.position = {0.0, 0.0, -2.5};
      schema::NativeGameVisualPrimitive backdropVis;
      backdropVis.kind = "primitive";
      backdropVis.shape = schema::NativeGameVisualPrimitiveShape::Box;
      backdropVis.size = {12.0, 8.0, 0.2};
      backdropVis.castShadow = false;
      backdropVis.receiveShadow = true;
      backdrop.visual = backdropVis;

      auto makeRiggedEntity = [](const std::string &id, double animTime, double yOffset = 0.0) {
        schema::NativeFrameEntity3D entity;
        entity.id = id;
        entity.transform.position = {0.0, yOffset, 0.0};
        schema::NativeFrameEntity3DVisualModel vis;
        vis.kind = "model";
        vis.assetId = "rigged-hero";
        vis.animation = 0;
        vis.animationTime = animTime;
        vis.animationLoop = false;
        vis.castShadow = true;
        vis.receiveShadow = true;
        entity.visual = vis;
        return entity;
      };

      QMatrix4x4 view, projection;
      view.lookAt(QVector3D(0.0F, 0.0F, 8.0F), QVector3D(0.0F, 0.0F, 0.0F),
                  QVector3D(0.0F, 1.0F, 0.0F));
      projection.perspective(45.0F, float(width) / float(height), 0.1F, 100.0F);
      const QMatrix4x4 vp = projection * view;
      const auto projectToTopLeftPixel = [&](QVector3D worldPos) -> QPoint {
        const QVector4D clipPos = vp * QVector4D(worldPos, 1.0F);
        const float ndcX = clipPos.x() / clipPos.w();
        const float ndcY = clipPos.y() / clipPos.w();
        const int px = static_cast<int>((ndcX * 0.5F + 0.5F) * float(width));
        const int py = static_cast<int>((0.5F - ndcY * 0.5F) * float(height));
        return QPoint(px, py);
      };

      const QPoint leftPx = projectToTopLeftPixel({-2.0F, 0.0F, 0.0F});
      const QPoint rightPx = projectToTopLeftPixel({2.0F, 0.0F, 0.0F});

      const auto sampleRgba = [&](const QRhiReadbackResult &rb,
                                  QPoint pt) -> std::array<std::uint8_t, 4> {
        const int h = rb.pixelSize.height();
        const int texY = rhi->isYUpInFramebuffer() ? (h - 1 - pt.y()) : pt.y();
        const std::size_t rowBytes =
            static_cast<std::size_t>(rb.data.size()) / static_cast<std::size_t>(h);
        const std::size_t off =
            static_cast<std::size_t>(texY) * rowBytes + static_cast<std::size_t>(pt.x()) * 4U;
        const auto *raw = reinterpret_cast<const std::uint8_t *>(rb.data.constData() + off);
        return {raw[0], raw[1], raw[2], raw[3]};
      };

      Scene3D scene3d;
      scene3d.setEntityPickingEnabled(true);

      const auto renderAndReadback = [&](const schema::NativeFrame3D &f, QRhiReadbackResult &rb) {
        QRhiCommandBuffer *cb = nullptr;
        const auto began = rhi->beginOffscreenFrame(&cb);
        if (began != QRhi::FrameOpSuccess) {
          throw Error("render", "beginOffscreenFrame failed");
        }
        const RenderReport r =
            scene3d.renderTyped(rhi, cb, target.get(), doc, f, models, images, fonts);
        auto *rbBatch = rhi->nextResourceUpdateBatch();
        rbBatch->readBackTexture(QRhiReadbackDescription(colorTex.get()), &rb);
        cb->resourceUpdate(rbBatch);
        const auto ended = rhi->endOffscreenFrame();
        if (ended != QRhi::FrameOpSuccess) {
          throw Error("render", "endOffscreenFrame failed");
        }
        rhi->finish();
        return r;
      };

      // Frame 1 at t = 0.0: rigged hero is deformed to x = -2.0 (left).
      schema::NativeFrame3D frame0;
      frame0.dimension = "3d";
      frame0.tick = 1;
      frame0.generation = 1;
      frame0.sceneId = "main";
      frame0.environment = env;
      frame0.camera = cam;
      frame0.entities = {sun, backdrop, makeRiggedEntity("hero", 0.0)};

      QRhiReadbackResult rb0;
      const RenderReport r0 = renderAndReadback(frame0, rb0);
      QCOMPARE(r0.gpuSkinning.value_or(false), true);
      QCOMPARE(r0.skinnedDraws.value_or(0), std::size_t(1));
      QCOMPARE(r0.skinnedSkeletons.value_or(0), std::size_t(1));
      QVERIFY(r0.skinPaletteBytes.value_or(0) > 0);
      QCOMPARE(r0.dynamicMeshAllocations.value_or(1), std::size_t(0));
      QVERIFY(r0.shadowDrawCalls.value_or(0) >= 1);
      const std::size_t meshCountAfterFirst = r0.sceneMeshCount.value_or(0);

      // Picking at t = 0.0 hits "hero" on the left and "backdrop" on the right.
      QCOMPARE(scene3d.pickEntityId(leftPx.x(), leftPx.y()), std::optional<std::string>("hero"));
      QCOMPARE(scene3d.pickEntityId(rightPx.x(), rightPx.y()),
               std::optional<std::string>("backdrop"));

      // Frame 2 at t = 0.5: rigged hero moves to x = +2.0 (right).
      schema::NativeFrame3D frame1 = frame0;
      frame1.tick = 31;
      frame1.entities = {sun, backdrop, makeRiggedEntity("hero", 0.5)};

      QRhiReadbackResult rb1;
      const RenderReport r1 = renderAndReadback(frame1, rb1);
      QCOMPARE(r1.skinnedDraws.value_or(0), std::size_t(1));
      QCOMPARE(r1.dynamicMeshAllocations.value_or(1), std::size_t(0));
      QCOMPARE(r1.sceneMeshCount.value_or(0), meshCountAfterFirst);

      // Picking at t = 0.5 hits "hero" on the right and "backdrop" on the left.
      QCOMPARE(scene3d.pickEntityId(rightPx.x(), rightPx.y()), std::optional<std::string>("hero"));
      QCOMPARE(scene3d.pickEntityId(leftPx.x(), leftPx.y()),
               std::optional<std::string>("backdrop"));

      // On-demand Scene3D::pickEntity also resolves the deformed GPU-skinned
      // position cleanly.
      const auto onDemandHit = scene3d.pickEntity(rhi, viewportSize, doc, frame1, models, images,
                                                  rightPx.x(), rightPx.y());
      QCOMPARE(onDemandHit, std::optional<std::string>("hero"));
      const auto onDemandLeft = scene3d.pickEntity(rhi, viewportSize, doc, frame1, models, images,
                                                   leftPx.x(), leftPx.y());
      QCOMPARE(onDemandLeft, std::optional<std::string>("backdrop"));

      // Verify Forward PBR pixels visibly changed between t = 0.0 and t = 0.5
      // at both the left and right projected positions (reddish hero vs grey
      // backdrop).
      const auto px0Left = sampleRgba(rb0, leftPx);
      const auto px0Right = sampleRgba(rb0, rightPx);
      const auto px1Left = sampleRgba(rb1, leftPx);
      const auto px1Right = sampleRgba(rb1, rightPx);
      const int leftRedDelta = std::abs(int(px0Left[0]) - int(px1Left[0])) +
                               std::abs(int(px0Left[1]) - int(px1Left[1])) +
                               std::abs(int(px0Left[2]) - int(px1Left[2]));
      const int rightRedDelta = std::abs(int(px0Right[0]) - int(px1Right[0])) +
                                std::abs(int(px0Right[1]) - int(px1Right[1])) +
                                std::abs(int(px0Right[2]) - int(px1Right[2]));
      QVERIFY2(leftRedDelta > 40, "Left pixel should change visibly as skinned mesh moves away");
      QVERIFY2(rightRedDelta > 40, "Right pixel should change visibly as skinned mesh arrives");
      QVERIFY(px0Left[0] > px0Left[2] + 30);
      QVERIFY(px1Right[0] > px1Right[2] + 30);

      // Frame 3: two animated instances share the same immutable GPU mesh
      // with distinct dynamic joint palette slices and zero dynamic mesh
      // allocations.
      schema::NativeFrame3D frame2 = frame0;
      frame2.tick = 32;
      frame2.entities = {sun, backdrop, makeRiggedEntity("hero-left", 0.0),
                         makeRiggedEntity("hero-right", 0.5)};
      QRhiReadbackResult rb2;
      const RenderReport r2 = renderAndReadback(frame2, rb2);
      QCOMPARE(r2.skinnedDraws.value_or(0), std::size_t(2));
      QCOMPARE(r2.skinnedSkeletons.value_or(0), std::size_t(2));
      QCOMPARE(r2.dynamicMeshAllocations.value_or(1), std::size_t(0));
      QCOMPARE(r2.sceneMeshCount.value_or(0), meshCountAfterFirst);
      QCOMPARE(scene3d.pickEntityId(leftPx.x(), leftPx.y()),
               std::optional<std::string>("hero-left"));
      QCOMPARE(scene3d.pickEntityId(rightPx.x(), rightPx.y()),
               std::optional<std::string>("hero-right"));

      // Verify the GPU-skinned shadow on the backdrop shifted from left to
      // right between t = 0.0 and t = 0.5 (shadow lands at y ~= -1.39 on z=-2.4).
      const QPoint shadowLeftPx = projectToTopLeftPixel({-2.0F, -1.35F, -2.4F});
      const QPoint shadowRightPx = projectToTopLeftPixel({2.0F, -1.35F, -2.4F});
      const auto sh0L = sampleRgba(rb0, shadowLeftPx);
      const auto sh0R = sampleRgba(rb0, shadowRightPx);
      const auto sh1L = sampleRgba(rb1, shadowLeftPx);
      const auto sh1R = sampleRgba(rb1, shadowRightPx);
      const int luma0L = int(sh0L[0]) + int(sh0L[1]) + int(sh0L[2]);
      const int luma0R = int(sh0R[0]) + int(sh0R[1]) + int(sh0R[2]);
      const int luma1L = int(sh1L[0]) + int(sh1L[1]) + int(sh1L[2]);
      const int luma1R = int(sh1R[0]) + int(sh1R[1]) + int(sh1R[2]);
      QVERIFY2(luma0L + 20 < luma0R, "Left shadow pixel should be darker than right at t = 0.0");
      QVERIFY2(luma1R + 20 < luma1L, "Right shadow pixel should be darker than left at t = 0.5");

      // Frame 4: 20 simultaneous skinned characters (> kDefaultBatchSize = 16)
      // exercise WorkerPool parallel batch evaluation + dynamic palette packing
      // with zero dynamic mesh allocations and zero extra GPU mesh entries.
      schema::NativeFrame3D crowdFrame = frame0;
      crowdFrame.tick = 33;
      crowdFrame.entities = {sun, backdrop};
      for (int i = 0; i < 20; ++i) {
        crowdFrame.entities.push_back(makeRiggedEntity(
            "crowd-" + std::to_string(i), (i % 2 == 0) ? 0.0 : 0.5, -2.0 + 0.2 * double(i)));
      }
      QRhiReadbackResult rbCrowd;
      const RenderReport rCrowd = renderAndReadback(crowdFrame, rbCrowd);
      QCOMPARE(rCrowd.skinnedDraws.value_or(0), std::size_t(20));
      QCOMPARE(rCrowd.skinnedSkeletons.value_or(0), std::size_t(20));
      QCOMPARE(rCrowd.dynamicMeshAllocations.value_or(1), std::size_t(0));
      QCOMPARE(rCrowd.sceneMeshCount.value_or(0), meshCountAfterFirst);

      // Verify non-skinned animated node hierarchy via evaluateJointWorld().
      auto rigidAnimModel = std::make_shared<PreparedModel>();
      rigidAnimModel->materials.push_back(mat);
      ModelPrimitive rigidPrim = prim;
      for (auto &v : rigidPrim.vertices) {
        v.joints = {0, 0, 0, 0};
        v.weights = {0.0F, 0.0F, 0.0F, 0.0F};
      }
      rigidAnimModel->meshes = {{rigidPrim}};
      ModelNode rigidNode;
      rigidNode.local = identityMatrix();
      rigidNode.mesh = 0;
      rigidNode.skin = -1;
      rigidAnimModel->nodes = {rigidNode};
      rigidAnimModel->roots = {0};
      ModelAnimation rigidClip;
      rigidClip.name = "slide_rigid";
      rigidClip.duration = 0.5F;
      AnimationChannel rigidTrans;
      rigidTrans.node = 0;
      rigidTrans.path = "translation";
      rigidTrans.interpolation = "LINEAR";
      rigidTrans.times = {0.0F, 0.5F};
      rigidTrans.values = {{-2.0F, 0.0F, 0.0F, 0.0F}, {2.0F, 0.0F, 0.0F, 0.0F}};
      rigidClip.channels.push_back(rigidTrans);
      rigidAnimModel->animations.push_back(rigidClip);

      auto rigidModels = std::make_shared<SceneModels3D>(*models);
      (*rigidModels)["rigid-anim"] = rigidAnimModel;
      schema::NativeFrame3D rigidFrame = frame0;
      rigidFrame.tick = 40;
      schema::NativeFrameEntity3D rigidEntity;
      rigidEntity.id = "rigid-mover";
      schema::NativeFrameEntity3DVisualModel rigidVis;
      rigidVis.kind = "model";
      rigidVis.assetId = "rigid-anim";
      rigidVis.animation = 0;
      rigidVis.animationTime = 0.5;
      rigidVis.animationLoop = false;
      rigidEntity.visual = rigidVis;
      rigidFrame.entities = {sun, backdrop, rigidEntity};
      const auto rigidHitRight = scene3d.pickEntity(rhi, viewportSize, doc, rigidFrame, rigidModels,
                                                    images, rightPx.x(), rightPx.y());
      QCOMPARE(rigidHitRight, std::optional<std::string>("rigid-mover"));
      const auto rigidHitLeft = scene3d.pickEntity(rhi, viewportSize, doc, rigidFrame, rigidModels,
                                                   images, leftPx.x(), leftPx.y());
      QCOMPARE(rigidHitLeft, std::optional<std::string>("backdrop"));
    };

    const int testedBackends = runOnGpuBackends(QRhi::Flags{}, runSkinningOnBackend);
    if (QTest::currentTestFailed()) {
      return;
    }
    if (testedBackends == 0) {
      QSKIP("No real GPU QRhi backend available in this offscreen environment");
    }
  }

  void scene3dGtaoDarkensCornerCreviceAndReportsGpuTiming() {
    initializePbrShaders();

    const auto runGtaoOnBackend = [&](QRhi *rhi, bool checkPixels) {
      constexpr int width = 256;
      constexpr int height = 192;
      const QSize viewportSize(width, height);

      std::unique_ptr<QRhiTexture> colorTex(
          rhi->newTexture(QRhiTexture::RGBA8, viewportSize, 1,
                          QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
      QVERIFY(colorTex->create());
      QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
      std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
      std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
      target->setRenderPassDescriptor(pass.get());
      QVERIFY(target->create());

      auto models = std::make_shared<SceneModels3D>();
      auto images = std::make_shared<RenderImages>();
      auto fonts = std::make_shared<RenderFonts>();

      schema::NativeGame3dDocument doc;
      doc.schemaVersion = 5;
      doc.engine = "native-cpp-1";
      doc.dimension = "3d";
      doc.id = "gtao-corner-doc";
      doc.title = "GTAO Corner Test";
      doc.revision = 1;
      doc.initialSceneId = "main";

      schema::NativeGameEnvironment3D env;
      env.background = "#10141c";
      env.ambient.color = "#ffffff";
      env.ambient.intensity = 2.0;
      env.shadows.enabled = false;
      env.postProcessing.enabled = true;
      env.postProcessing.toneMapping = "agx";
      env.postProcessing.antialias = "smaa";
      env.postProcessing.exposure = 1.0;

      schema::NativeGameFixedCamera cam;
      cam.position = {0.0, 2.2, 4.0};
      cam.target = {0.0, 0.4, 0.0};
      cam.fov = 45.0;
      cam.near = 0.1;
      cam.far = 50.0;

      auto makeWallBox = [](const std::string &id, double x, double y, double z, double sx,
                            double sy, double sz) {
        schema::NativeFrameEntity3D entity;
        entity.id = id;
        entity.transform.position = {x, y, z};
        schema::NativeGameVisualPrimitive vis;
        vis.kind = "primitive";
        vis.shape = schema::NativeGameVisualPrimitiveShape::Box;
        vis.size = {sx, sy, sz};
        schema::NativeGameMaterial3D mat;
        mat.color = "#d8d8d8";
        mat.metalness = 0.0;
        mat.roughness = 0.9;
        vis.material = mat;
        entity.visual = vis;
        return entity;
      };

      // Concave 90-degree corner: floor top at y = 0.0, wall front at z = 0.0.
      schema::NativeFrame3D frame;
      frame.dimension = "3d";
      frame.tick = 1;
      frame.generation = 1;
      frame.sceneId = "main";
      frame.environment = env;
      frame.camera = cam;
      frame.entities = {
          makeWallBox("floor", 0.0, -0.25, 0.0, 12.0, 0.5, 12.0),
          makeWallBox("wall", 0.0, 3.0, -0.25, 12.0, 6.0, 0.5),
      };

      QMatrix4x4 view, projection;
      view.lookAt(QVector3D(0.0F, 2.2F, 4.0F), QVector3D(0.0F, 0.4F, 0.0F),
                  QVector3D(0.0F, 1.0F, 0.0F));
      projection.perspective(45.0F, float(width) / float(height), 0.1F, 50.0F);
      const QMatrix4x4 vp = projection * view;
      const auto projectToTopLeftPixel = [&](QVector3D worldPos) -> QPoint {
        const QVector4D clipPos = vp * QVector4D(worldPos, 1.0F);
        const float ndcX = clipPos.x() / clipPos.w();
        const float ndcY = clipPos.y() / clipPos.w();
        const int px = static_cast<int>((ndcX * 0.5F + 0.5F) * float(width));
        const int py = static_cast<int>((0.5F - ndcY * 0.5F) * float(height));
        return QPoint(std::clamp(px, 1, width - 2), std::clamp(py, 1, height - 2));
      };

      const QPoint creviceWallPx = projectToTopLeftPixel({0.0F, 0.10F, 0.0F});
      const QPoint creviceFloorPx = projectToTopLeftPixel({0.0F, 0.0F, 0.12F});
      const QPoint openWallPx = projectToTopLeftPixel({0.0F, 2.2F, 0.0F});
      const QPoint openFloorPx = projectToTopLeftPixel({0.0F, 0.0F, 2.2F});

      const auto sampleLuma = [&](const QRhiReadbackResult &rb, QPoint pt) -> double {
        const int h = rb.pixelSize.height();
        const int texY = rhi->isYUpInFramebuffer() ? (h - 1 - pt.y()) : pt.y();
        const std::size_t rowBytes =
            static_cast<std::size_t>(rb.data.size()) / static_cast<std::size_t>(h);
        const std::size_t off =
            static_cast<std::size_t>(texY) * rowBytes + static_cast<std::size_t>(pt.x()) * 4U;
        const auto *raw = reinterpret_cast<const std::uint8_t *>(rb.data.constData() + off);
        return (double(raw[0]) + double(raw[1]) + double(raw[2])) / 3.0;
      };

      Scene3D scene3d;
      QCOMPARE(scene3d.gtaoEnabled(), false);

      const auto renderAndReadback = [&](QRhiReadbackResult &rb) {
        QRhiCommandBuffer *cb = nullptr;
        const auto began = rhi->beginOffscreenFrame(&cb);
        if (began != QRhi::FrameOpSuccess) {
          throw Error("render", "beginOffscreenFrame failed");
        }
        const RenderReport r =
            scene3d.renderTyped(rhi, cb, target.get(), doc, frame, models, images, fonts);
        auto *rbBatch = rhi->nextResourceUpdateBatch();
        rbBatch->readBackTexture(QRhiReadbackDescription(colorTex.get()), &rb);
        cb->resourceUpdate(rbBatch);
        const auto ended = rhi->endOffscreenFrame();
        if (ended != QRhi::FrameOpSuccess) {
          throw Error("render", "endOffscreenFrame failed");
        }
        rhi->finish();
        return r;
      };

      // Render 2 frames with GTAO disabled so GPU timestamp query completes on
      // backends that support QRhi::Timestamps.
      QRhiReadbackResult rbOff;
      (void)renderAndReadback(rbOff);
      frame.tick = 2;
      const RenderReport reportOff = renderAndReadback(rbOff);

      QCOMPARE(reportOff.gtaoEnabled.value_or(true), false);
      QCOMPARE(reportOff.gtaoTextureBytes.value_or(1), std::size_t(0));
      QVERIFY(reportOff.renderCpuMs.has_value());
      const double cpuMsOff = *reportOff.renderCpuMs;
      QVERIFY(std::isfinite(cpuMsOff) && cpuMsOff >= 0.0);
      QVERIFY(reportOff.gpuTimestampsSupported.has_value());
      const bool tsSupported = *reportOff.gpuTimestampsSupported;
      QVERIFY(reportOff.gpuFrameMs.has_value());
      const double gpuMsOff = *reportOff.gpuFrameMs;
      QVERIFY(std::isfinite(gpuMsOff) && gpuMsOff >= 0.0);

      // Render 2 frames with GTAO enabled.
      scene3d.setGtaoEnabled(true);
      QCOMPARE(scene3d.gtaoEnabled(), true);
      QRhiReadbackResult rbOn;
      frame.tick = 3;
      (void)renderAndReadback(rbOn);
      frame.tick = 4;
      const RenderReport reportOn = renderAndReadback(rbOn);

      QCOMPARE(reportOn.gtaoEnabled.value_or(false), true);
      QVERIFY(reportOn.gtaoTextureBytes.value_or(0) > 0);
      const double cpuMsOn = reportOn.renderCpuMs.value_or(-1.0);
      QVERIFY(std::isfinite(cpuMsOn) && cpuMsOn >= 0.0);
      const double gpuMsOn = reportOn.gpuFrameMs.value_or(-1.0);
      QVERIFY(std::isfinite(gpuMsOn) && gpuMsOn >= 0.0);
      if (tsSupported) {
        QVERIFY(reportOn.gpuTimestampsSupported.value_or(false));
      }

      if (checkPixels) {
        const double creviceOff =
            0.5 * (sampleLuma(rbOff, creviceWallPx) + sampleLuma(rbOff, creviceFloorPx));
        const double creviceOn =
            0.5 * (sampleLuma(rbOn, creviceWallPx) + sampleLuma(rbOn, creviceFloorPx));
        const double openWallOff = sampleLuma(rbOff, openWallPx);
        const double openWallOn = sampleLuma(rbOn, openWallPx);
        const double openFloorOff = sampleLuma(rbOff, openFloorPx);
        const double openFloorOn = sampleLuma(rbOn, openFloorPx);

        QVERIFY2(creviceOn + 12.0 < creviceOff,
                 qPrintable(QString("Expected GTAO to darken 90-deg corner crevice "
                                    "(off=%1, on=%2)")
                                .arg(creviceOff)
                                .arg(creviceOn)));
        QVERIFY2(creviceOn + 12.0 < openWallOn,
                 qPrintable(QString("Expected corner crevice (%1) to be darker than "
                                    "open wall (%2)")
                                .arg(creviceOn)
                                .arg(openWallOn)));
        QVERIFY2(openWallOn >= openWallOff - 12.0,
                 qPrintable(QString("Expected flat open wall to stay bright "
                                    "(off=%1, on=%2)")
                                .arg(openWallOff)
                                .arg(openWallOn)));
        QVERIFY2(openFloorOn >= openFloorOff - 12.0,
                 qPrintable(QString("Expected flat open floor to stay bright "
                                    "(off=%1, on=%2)")
                                .arg(openFloorOff)
                                .arg(openFloorOn)));

        // Also verify in-frame async picking callback on an active command buffer.
        std::optional<std::string> pickedWall;
        std::optional<std::string> pickedFloor;
        bool wallDone = false;
        bool floorDone = false;
        {
          QRhiCommandBuffer *cb = nullptr;
          QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
          scene3d.requestPickInFrame(rhi, cb, viewportSize, doc, frame, models, images,
                                     openWallPx.x(), openWallPx.y(),
                                     [&](std::optional<std::string> id) {
                                       pickedWall = std::move(id);
                                       wallDone = true;
                                     });
          scene3d.requestPickInFrame(rhi, cb, viewportSize, doc, frame, models, images,
                                     openFloorPx.x(), openFloorPx.y(),
                                     [&](std::optional<std::string> id) {
                                       pickedFloor = std::move(id);
                                       floorDone = true;
                                     });
          QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
          rhi->finish();
        }
        QVERIFY(wallDone);
        QVERIFY(floorDone);
        QCOMPARE(pickedWall, std::optional<std::string>("wall"));
        QCOMPARE(pickedFloor, std::optional<std::string>("floor"));
      }
    };

    // Always verify QRhi::Null execution path (timing + GTAO passes).
    {
      QRhiNullInitParams nullParams;
      std::unique_ptr<QRhi> nullRhi(QRhi::create(QRhi::Null, &nullParams));
      QVERIFY(bool(nullRhi));
      runGtaoOnBackend(nullRhi.get(), false);
      if (QTest::currentTestFailed()) {
        return;
      }
    }

    const int testedBackends =
        runOnGpuBackends(QRhi::EnableTimestamps, [&](QRhi *rhi) { runGtaoOnBackend(rhi, true); });
    if (QTest::currentTestFailed()) {
      return;
    }
    if (testedBackends == 0) {
      QSKIP("No real GPU QRhi backend available in this offscreen environment");
    }
  }

  void scene3dHardwareInstancingCollapsesRepeatedStaticMeshes() {
    initializePbrShaders();

    const auto runInstancingOnBackend = [&](QRhi *rhi, bool checkPixels) {
      constexpr int width = 256;
      constexpr int height = 192;
      const QSize viewportSize(width, height);

      std::unique_ptr<QRhiTexture> colorTex(
          rhi->newTexture(QRhiTexture::RGBA8, viewportSize, 1,
                          QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
      QVERIFY(colorTex->create());
      QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
      std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
      std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
      target->setRenderPassDescriptor(pass.get());
      QVERIFY(target->create());

      auto models = std::make_shared<SceneModels3D>();
      auto images = std::make_shared<RenderImages>();
      auto fonts = std::make_shared<RenderFonts>();

      schema::NativeGame3dDocument doc;
      doc.schemaVersion = 5;
      doc.engine = "native-cpp-1";
      doc.dimension = "3d";
      doc.id = "hardware-instancing-doc";
      doc.title = "Hardware Instancing Test";
      doc.revision = 1;
      doc.initialSceneId = "main";

      schema::NativeGameEnvironment3D env;
      env.background = "#101824";
      env.ambient.color = "#ffffff";
      env.ambient.intensity = 0.45;
      env.shadows.enabled = true;
      env.shadows.mapSize = int64_t(512);
      env.shadows.extent = 16.0;
      schema::NativeGameEnvironment3DShadowsCascades cascades;
      cascades.count = 2;
      cascades.split = 0.5;
      cascades.maxDistance = 40.0;
      env.shadows.cascades = cascades;
      env.postProcessing.enabled = true;
      env.postProcessing.toneMapping = "agx";
      env.postProcessing.antialias = "smaa";
      env.postProcessing.exposure = 1.0;

      schema::NativeGameFixedCamera cam;
      cam.position = {0.0, 9.5, 13.5};
      cam.target = {0.0, 0.0, 0.0};
      cam.fov = 45.0;
      cam.near = 0.1;
      cam.far = 100.0;

      schema::NativeFrameEntity3D sun;
      sun.id = "sun";
      sun.transform.position = {6.0, 12.0, 8.0};
      const QQuaternion sunRot = QQuaternion::fromEulerAngles(-38.0F, 28.0F, 0.0F).normalized();
      sun.transform.rotation = {sunRot.x(), sunRot.y(), sunRot.z(), sunRot.scalar()};
      schema::NativeGameLight3DDirectional dirLight;
      dirLight.kind = "directional";
      dirLight.color = "#fff4e0";
      dirLight.intensity = 2.4;
      dirLight.castShadow = true;
      sun.light3d = dirLight;

      schema::NativeFrameEntity3D ground;
      ground.id = "ground";
      ground.transform.position = {0.0, -1.2, 0.0};
      schema::NativeGameVisualPrimitive groundVis;
      groundVis.kind = "primitive";
      groundVis.shape = schema::NativeGameVisualPrimitiveShape::Box;
      groundVis.size = {30.0, 0.4, 30.0};
      groundVis.castShadow = false;
      groundVis.receiveShadow = true;
      schema::NativeGameMaterial3D groundMat;
      groundMat.color = "#5a6878";
      groundMat.metalness = 0.0;
      groundMat.roughness = 0.85;
      groundVis.material = groundMat;
      ground.visual = groundVis;

      auto buildGridFrame = [&](bool forceDistinctMaterials) {
        schema::NativeFrame3D frame;
        frame.dimension = "3d";
        frame.tick = 1;
        frame.generation = 1;
        frame.sceneId = "main";
        frame.environment = env;
        frame.camera = cam;
        frame.entities.push_back(sun);
        frame.entities.push_back(ground);
        for (int row = 0; row < 8; ++row) {
          for (int col = 0; col < 8; ++col) {
            const int idx = row * 8 + col;
            schema::NativeFrameEntity3D cube;
            cube.id = "cube-" + std::to_string(idx);
            cube.transform.position = {(col - 3.5) * 1.45, 0.25 * double((row + col) % 3),
                                       (row - 3.5) * 1.45};
            const QQuaternion rot =
                QQuaternion::fromEulerAngles(float((row * 17) % 35), float((col * 29) % 90), 0.0F)
                    .normalized();
            cube.transform.rotation = {rot.x(), rot.y(), rot.z(), rot.scalar()};
            cube.transform.scale = {0.55 + 0.14 * double(col % 3), 0.50 + 0.22 * double(row % 3),
                                    0.60 + 0.12 * double((row + col) % 3)};
            schema::NativeGameVisualPrimitive vis;
            vis.kind = "primitive";
            vis.shape = schema::NativeGameVisualPrimitiveShape::Box;
            vis.size = {1.0, 1.0, 1.0};
            vis.castShadow = true;
            vis.receiveShadow = true;
            schema::NativeGameMaterial3D mat;
            mat.color = "#c86432";
            mat.metalness = 0.15;
            mat.roughness = 0.55;
            mat.alphaMode = schema::NativeGameMaterial3DAlphaMode::Opaque;
            // Opaque materials ignore alphaCutoff in shaders, so varying it
            // forces the non-instanced path without altering shaded pixels.
            mat.alphaCutoff = forceDistinctMaterials ? (0.01 * double(idx + 1)) : 0.5;
            vis.material = mat;
            cube.visual = vis;
            frame.entities.push_back(std::move(cube));
          }
        }
        return frame;
      };

      const auto renderAndReadback = [&](Scene3D &renderer, const schema::NativeFrame3D &f,
                                         const std::shared_ptr<const SceneModels3D> &frameModels,
                                         QRhiReadbackResult &rb) {
        QRhiCommandBuffer *cb = nullptr;
        const auto began = rhi->beginOffscreenFrame(&cb);
        if (began != QRhi::FrameOpSuccess) {
          throw Error("render", "beginOffscreenFrame failed");
        }
        const RenderReport r =
            renderer.renderTyped(rhi, cb, target.get(), doc, f, frameModels, images, fonts);
        if (checkPixels) {
          auto *rbBatch = rhi->nextResourceUpdateBatch();
          rbBatch->readBackTexture(QRhiReadbackDescription(colorTex.get()), &rb);
          cb->resourceUpdate(rbBatch);
        }
        const auto ended = rhi->endOffscreenFrame();
        if (ended != QRhi::FrameOpSuccess) {
          throw Error("render", "endOffscreenFrame failed");
        }
        rhi->finish();
        return r;
      };

      const schema::NativeFrame3D instancedFrame = buildGridFrame(false);
      const schema::NativeFrame3D referenceFrame = buildGridFrame(true);

      Scene3D instancedScene;
      instancedScene.setEntityPickingEnabled(checkPixels);
      QRhiReadbackResult rbInstanced;
      const RenderReport instReport =
          renderAndReadback(instancedScene, instancedFrame, models, rbInstanced);

      QVERIFY(instReport.entitiesRendered >= std::size_t(64));
      QCOMPARE(instReport.entitiesRendered, std::size_t(65));
      QCOMPARE(instReport.instancedBatches.value_or(0), std::size_t(1));
      QCOMPARE(instReport.instancedEntities.value_or(0), std::size_t(64));
      QCOMPARE(instReport.instanceBufferBytes.value_or(0),
               std::size_t(64) * sizeof(SceneInstanceData3D));
      QVERIFY2(instReport.drawCalls < std::size_t(15),
               qPrintable(
                   QString("Expected instanced drawCalls < 15, got %1").arg(instReport.drawCalls)));
      QCOMPARE(instReport.drawCalls, std::size_t(2));
      QCOMPARE(instReport.shadowDrawCalls.value_or(0), std::size_t(2));

      Scene3D referenceScene;
      QRhiReadbackResult rbReference;
      const RenderReport refReport =
          renderAndReadback(referenceScene, referenceFrame, models, rbReference);

      QCOMPARE(refReport.entitiesRendered, std::size_t(65));
      QCOMPARE(refReport.instancedBatches.value_or(1), std::size_t(0));
      QCOMPARE(refReport.instancedEntities.value_or(1), std::size_t(0));
      QCOMPARE(refReport.drawCalls, std::size_t(65));
      // R2-5 per-cascade frustum culling skips unbatched casters outside
      // cascade 0 (127/128 draws here), while pixel parity remains exact.
      QVERIFY(refReport.shadowDrawCalls.value_or(0) >= std::size_t(120) &&
              refReport.shadowDrawCalls.value_or(0) <= std::size_t(128));
      QCOMPARE(instReport.sceneTriangles, refReport.sceneTriangles);
      QVERIFY(refReport.shadowTriangles.value_or(0) <= instReport.shadowTriangles.value_or(0));

      const auto assertPixelParity = [&](const QRhiReadbackResult &a, const QRhiReadbackResult &b,
                                         const char *label) {
        QCOMPARE(a.pixelSize, b.pixelSize);
        QCOMPARE(a.data.size(), b.data.size());
        QVERIFY(!a.data.isEmpty());
        const int h = a.pixelSize.height();
        const int w = a.pixelSize.width();
        const std::size_t rowBytes =
            static_cast<std::size_t>(a.data.size()) / static_cast<std::size_t>(h);
        int maxDiff = 0;
        int nonBackgroundPixels = 0;
        for (int y = 0; y < h; ++y) {
          const auto *rowA = reinterpret_cast<const std::uint8_t *>(
              a.data.constData() + static_cast<std::size_t>(y) * rowBytes);
          const auto *rowB = reinterpret_cast<const std::uint8_t *>(
              b.data.constData() + static_cast<std::size_t>(y) * rowBytes);
          for (int x = 0; x < w; ++x) {
            const std::size_t pxOffset = static_cast<std::size_t>(x) * 4U;
            for (std::size_t c = 0; c < 3; ++c) {
              const int diff = std::abs(int(rowA[pxOffset + c]) - int(rowB[pxOffset + c]));
              maxDiff = std::max(maxDiff, diff);
            }
            if (rowA[pxOffset] > 40 || rowA[pxOffset + 1] > 40 || rowA[pxOffset + 2] > 40) {
              ++nonBackgroundPixels;
            }
          }
        }
        QVERIFY2(nonBackgroundPixels > 1000,
                 qPrintable(QString("%1: expected rendered scene pixels").arg(label)));
        QVERIFY2(maxDiff <= 2,
                 qPrintable(
                     QString("%1: expected maxChannelDiff <= 2, got %2").arg(label).arg(maxDiff)));
      };

      if (checkPixels) {
        assertPixelParity(rbInstanced, rbReference, "64-cube-grid");

        // Verify GPU Prepass3D picking still resolves individual instances.
        QMatrix4x4 view, projection;
        view.lookAt(QVector3D(0.0F, 9.5F, 13.5F), QVector3D(0.0F, 0.0F, 0.0F),
                    QVector3D(0.0F, 1.0F, 0.0F));
        projection.perspective(45.0F, float(width) / float(height), 0.1F, 100.0F);
        const QMatrix4x4 vp = projection * view;
        const auto projectToTopLeftPixel = [&](QVector3D worldPos) -> QPoint {
          const QVector4D clipPos = vp * QVector4D(worldPos, 1.0F);
          const float ndcX = clipPos.x() / clipPos.w();
          const float ndcY = clipPos.y() / clipPos.w();
          const int px = static_cast<int>((ndcX * 0.5F + 0.5F) * float(width));
          const int py = static_cast<int>((0.5F - ndcY * 0.5F) * float(height));
          return QPoint(px, py);
        };
        for (const int idx : {0, 27, 63}) {
          const auto &cube = instancedFrame.entities[2 + std::size_t(idx)];
          const QVector3D center(float(cube.transform.position[0]),
                                 float(cube.transform.position[1]),
                                 float(cube.transform.position[2]));
          const QPoint px = projectToTopLeftPixel(center);
          const auto picked = instancedScene.pickEntityId(px.x(), px.y());
          QVERIFY2(picked.has_value(), qPrintable(QString("Expected Prepass3D pick hit for %1")
                                                      .arg(QString::fromStdString(cube.id))));
          QCOMPARE(*picked, cube.id);
        }
      }

      // Also verify indexed glTF meshes, mirrored-scale batch separation (CW
      // vs CCW), and exclusion of cameraRelative models.
      auto makeIndexedBoxModel = [](float alphaCutoff) {
        auto model = std::make_shared<PreparedModel>();
        ModelMaterial mat;
        mat.color = {0.25F, 0.72F, 0.85F, 1.0F};
        mat.metallic = 0.2F;
        mat.roughness = 0.45F;
        mat.alphaMode = "OPAQUE";
        mat.alphaCutoff = alphaCutoff;
        model->materials.push_back(mat);

        ModelPrimitive prim;
        prim.material = 0;
        const std::array<std::array<float, 3>, 6> normals = {
            {{0, 0, 1}, {0, 0, -1}, {1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}}};
        const std::array<std::array<std::array<float, 3>, 4>, 6> faces = {{
            {{{-0.5F, -0.5F, 0.5F}, {0.5F, -0.5F, 0.5F}, {0.5F, 0.5F, 0.5F}, {-0.5F, 0.5F, 0.5F}}},
            {{{0.5F, -0.5F, -0.5F},
              {-0.5F, -0.5F, -0.5F},
              {-0.5F, 0.5F, -0.5F},
              {0.5F, 0.5F, -0.5F}}},
            {{{0.5F, -0.5F, 0.5F}, {0.5F, -0.5F, -0.5F}, {0.5F, 0.5F, -0.5F}, {0.5F, 0.5F, 0.5F}}},
            {{{-0.5F, -0.5F, -0.5F},
              {-0.5F, -0.5F, 0.5F},
              {-0.5F, 0.5F, 0.5F},
              {-0.5F, 0.5F, -0.5F}}},
            {{{-0.5F, 0.5F, 0.5F}, {0.5F, 0.5F, 0.5F}, {0.5F, 0.5F, -0.5F}, {-0.5F, 0.5F, -0.5F}}},
            {{{-0.5F, -0.5F, -0.5F},
              {0.5F, -0.5F, -0.5F},
              {0.5F, -0.5F, 0.5F},
              {-0.5F, -0.5F, 0.5F}}},
        }};
        for (std::size_t f = 0; f < 6; ++f) {
          const auto baseIdx = static_cast<std::uint32_t>(prim.vertices.size());
          for (std::size_t k = 0; k < 4; ++k) {
            ModelVertex v;
            v.position = faces[f][k];
            v.normal = normals[f];
            prim.vertices.push_back(v);
          }
          prim.indices.insert(prim.indices.end(), {baseIdx, baseIdx + 1, baseIdx + 2, baseIdx,
                                                   baseIdx + 2, baseIdx + 3});
        }
        model->meshes = {{prim}};
        ModelNode node;
        node.local = identityMatrix();
        node.mesh = 0;
        node.skin = -1;
        model->nodes = {node};
        model->roots = {0};
        return model;
      };

      auto indexedModels = std::make_shared<SceneModels3D>();
      (*indexedModels)["box-shared"] = makeIndexedBoxModel(0.5F);
      for (int i = 0; i < 5; ++i) {
        (*indexedModels)["box-ref-" + std::to_string(i)] = makeIndexedBoxModel(0.1F * float(i + 1));
      }

      auto buildIndexedFrame = [&](bool useDistinctAssets) {
        schema::NativeFrame3D frame;
        frame.dimension = "3d";
        frame.tick = 2;
        frame.generation = 1;
        frame.sceneId = "main";
        frame.environment = env;
        schema::NativeGameFixedCamera idxCam;
        idxCam.position = {0.0, 2.5, 9.0};
        idxCam.target = {0.0, 0.0, 0.0};
        idxCam.fov = 45.0;
        idxCam.near = 0.1;
        idxCam.far = 100.0;
        frame.camera = idxCam;
        frame.entities.push_back(sun);

        struct Spec {
          const char *id;
          std::array<double, 3> pos;
          std::array<double, 3> scale;
          bool cameraRelative;
        };
        const std::array<Spec, 5> specs = {{
            {"idx-pos-0", {-3.0, 0.0, 0.0}, {1.2, 0.7, 0.9}, false},
            {"idx-pos-1", {-1.0, 0.2, 0.5}, {0.8, 1.3, 1.0}, false},
            {"idx-neg-0", {1.2, 0.0, 0.0}, {-1.1, 0.9, 1.0}, false},
            {"idx-neg-1", {3.0, -0.1, 0.4}, {-0.9, 1.2, 0.8}, false},
            {"idx-camrel", {0.0, 2.0, 0.0}, {0.7, 0.7, 0.7}, true},
        }};
        for (std::size_t i = 0; i < specs.size(); ++i) {
          schema::NativeFrameEntity3D e;
          e.id = specs[i].id;
          e.transform.position = specs[i].pos;
          e.transform.scale = specs[i].scale;
          schema::NativeFrameEntity3DVisualModel vis;
          vis.kind = "model";
          vis.assetId = useDistinctAssets ? ("box-ref-" + std::to_string(i)) : "box-shared";
          vis.castShadow = true;
          vis.receiveShadow = true;
          if (specs[i].cameraRelative) {
            vis.cameraRelative = true;
          }
          e.visual = vis;
          frame.entities.push_back(std::move(e));
        }
        return frame;
      };

      QRhiReadbackResult rbIdxInstanced;
      const RenderReport idxInstReport = renderAndReadback(instancedScene, buildIndexedFrame(false),
                                                           indexedModels, rbIdxInstanced);
      QCOMPARE(idxInstReport.entitiesRendered, std::size_t(5));
      QCOMPARE(idxInstReport.instancedBatches.value_or(0), std::size_t(2));
      QCOMPARE(idxInstReport.instancedEntities.value_or(0), std::size_t(4));
      QCOMPARE(idxInstReport.drawCalls, std::size_t(3));
      QCOMPARE(idxInstReport.shadowDrawCalls.value_or(0), std::size_t(6));

      QRhiReadbackResult rbIdxRef;
      const RenderReport idxRefReport =
          renderAndReadback(referenceScene, buildIndexedFrame(true), indexedModels, rbIdxRef);
      QCOMPARE(idxRefReport.instancedBatches.value_or(1), std::size_t(0));
      QCOMPARE(idxRefReport.drawCalls, std::size_t(5));
      QCOMPARE(idxRefReport.shadowDrawCalls.value_or(0), std::size_t(10));

      if (checkPixels) {
        assertPixelParity(rbIdxInstanced, rbIdxRef, "indexed-mirrored-cameraRelative");
      }
    };

    // Always verify batching & draw-call collapse on QRhi::Null.
    {
      QRhiNullInitParams nullParams;
      std::unique_ptr<QRhi> nullRhi(QRhi::create(QRhi::Null, &nullParams));
      QVERIFY(bool(nullRhi));
      runInstancingOnBackend(nullRhi.get(), false);
      if (QTest::currentTestFailed()) {
        return;
      }
    }

    const int testedBackends =
        runOnGpuBackends(QRhi::Flags{}, [&](QRhi *rhi) { runInstancingOnBackend(rhi, true); });
    if (QTest::currentTestFailed()) {
      return;
    }
    if (testedBackends == 0) {
      QSKIP("No real GPU QRhi backend available in this offscreen environment");
    }
  }

  void scene3dUnnormalizedSkinWeightsMatchNormalized() {
    initializePbrShaders();
    const auto runWeightNormOnBackend = [&](QRhi *rhi) {
      constexpr int width = 128;
      constexpr int height = 128;
      const QSize viewportSize(width, height);

      std::unique_ptr<QRhiTexture> colorTex(
          rhi->newTexture(QRhiTexture::RGBA8, viewportSize, 1,
                          QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
      QVERIFY(colorTex->create());
      QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
      std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
      std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
      target->setRenderPassDescriptor(pass.get());
      QVERIFY(target->create());

      auto makeRiggedQuad = [](std::size_t jointCount, std::array<std::uint16_t, 4> joints,
                               std::array<float, 4> weights) {
        auto model = std::make_shared<PreparedModel>();
        ModelMaterial mat;
        mat.color = {0.92F, 0.35F, 0.2F, 1.0F};
        mat.metallic = 0.0F;
        mat.roughness = 0.6F;
        mat.alphaMode = "OPAQUE";
        mat.doubleSided = true;
        model->materials.push_back(mat);

        ModelPrimitive prim;
        prim.material = 0;
        const std::array<std::array<float, 3>, 4> quad = {
            {{-0.9F, -0.9F, 0.0F}, {0.9F, -0.9F, 0.0F}, {0.9F, 0.9F, 0.0F}, {-0.9F, 0.9F, 0.0F}}};
        for (const auto &pos : quad) {
          ModelVertex v;
          v.position = pos;
          v.normal = {0.0F, 0.0F, 1.0F};
          v.joints = joints;
          v.weights = weights;
          prim.vertices.push_back(v);
        }
        prim.indices = {0, 1, 2, 0, 2, 3};
        model->meshes = {{prim}};

        model->nodes.resize(jointCount);
        for (std::size_t i = 0; i < jointCount; ++i) {
          model->nodes[i].local = identityMatrix();
        }
        model->nodes[0].mesh = 0;
        model->nodes[0].skin = 0;
        for (std::size_t i = 1; i < jointCount; ++i) {
          model->nodes[0].children.push_back(static_cast<int>(i));
        }
        model->roots = {0};

        ModelSkin skin;
        for (std::size_t i = 0; i < jointCount; ++i) {
          skin.joints.push_back(static_cast<int>(i));
          skin.inverseBind.push_back(identityMatrix());
        }
        model->skins.push_back(std::move(skin));

        ModelAnimation clip;
        clip.name = "shift";
        clip.duration = 1.0F;
        AnimationChannel ch;
        ch.node = 1;
        ch.path = "translation";
        ch.interpolation = "LINEAR";
        ch.times = {0.0F, 1.0F};
        ch.values = {{1.4F, 0.25F, 0.0F, 0.0F}, {1.4F, 0.25F, 0.0F, 0.0F}};
        clip.channels.push_back(std::move(ch));
        model->animations.push_back(std::move(clip));
        return model;
      };

      schema::NativeGame3dDocument doc;
      doc.schemaVersion = 5;
      doc.engine = "native-cpp-1";
      doc.dimension = "3d";
      doc.id = "skin-weight-norm-doc";
      doc.title = "Skin Weight Normalization";
      doc.revision = 1;
      doc.initialSceneId = "main";

      schema::NativeGameEnvironment3D env;
      env.background = "#05070c";
      env.ambient.color = "#ffffff";
      env.ambient.intensity = 0.85;
      env.shadows.enabled = false;
      env.shadows.mapSize = int64_t(512);
      env.shadows.extent = 10.0;
      env.postProcessing.enabled = true;
      env.postProcessing.toneMapping = "agx";
      env.postProcessing.antialias = "smaa";
      env.postProcessing.exposure = 1.0;

      schema::NativeGameFixedCamera cam;
      cam.position = {0.0, 0.0, 6.5};
      cam.target = {0.0, 0.0, 0.0};
      cam.fov = 45.0;
      cam.near = 0.1;
      cam.far = 100.0;

      auto images = std::make_shared<RenderImages>();
      auto fonts = std::make_shared<RenderFonts>();

      auto renderModel = [&](const std::shared_ptr<PreparedModel> &model,
                             QRhiReadbackResult &rbOut) -> RenderReport {
        Scene3D scene;
        auto models = std::make_shared<SceneModels3D>();
        (*models)["rig"] = model;
        schema::NativeFrame3D frame;
        frame.dimension = "3d";
        frame.tick = 1;
        frame.generation = 1;
        frame.sceneId = "main";
        frame.environment = env;
        frame.camera = cam;

        schema::NativeFrameEntity3D entity;
        entity.id = "quad";
        schema::NativeFrameEntity3DVisualModel vis;
        vis.kind = "model";
        vis.assetId = "rig";
        vis.animation = int64_t(0);
        vis.animationTime = 0.5;
        vis.animationLoop = true;
        vis.castShadow = false;
        vis.receiveShadow = false;
        entity.visual = vis;
        frame.entities.push_back(std::move(entity));

        QRhiCommandBuffer *cb = nullptr;
        const auto began = rhi->beginOffscreenFrame(&cb);
        if (began != QRhi::FrameOpSuccess) {
          return {};
        }
        const RenderReport report =
            scene.renderTyped(rhi, cb, target.get(), doc, frame, models, images, fonts);
        auto *rbBatch = rhi->nextResourceUpdateBatch();
        rbBatch->readBackTexture(QRhiReadbackDescription(colorTex.get()), &rbOut);
        cb->resourceUpdate(rbBatch);
        (void)rhi->endOffscreenFrame();
        rhi->finish();
        return report;
      };

      auto assertParity = [&](const QRhiReadbackResult &a, const QRhiReadbackResult &b,
                              const char *label) {
        QCOMPARE(a.pixelSize, b.pixelSize);
        QCOMPARE(a.data.size(), b.data.size());
        QVERIFY(!a.data.isEmpty());
        const int h = a.pixelSize.height();
        const int w = a.pixelSize.width();
        const std::size_t rowBytes =
            static_cast<std::size_t>(a.data.size()) / static_cast<std::size_t>(h);
        int maxDiff = 0;
        int litPixels = 0;
        for (int y = 0; y < h; ++y) {
          const auto *rowA = reinterpret_cast<const std::uint8_t *>(
              a.data.constData() + static_cast<std::size_t>(y) * rowBytes);
          const auto *rowB = reinterpret_cast<const std::uint8_t *>(
              b.data.constData() + static_cast<std::size_t>(y) * rowBytes);
          for (int x = 0; x < w; ++x) {
            const std::size_t px = static_cast<std::size_t>(x) * 4U;
            for (std::size_t c = 0; c < 3; ++c) {
              maxDiff = std::max(maxDiff, std::abs(int(rowA[px + c]) - int(rowB[px + c])));
            }
            if (rowA[px] > 60) {
              ++litPixels;
            }
          }
        }
        QVERIFY2(litPixels > 100,
                 qPrintable(QString("%1: expected rendered skinned quad pixels").arg(label)));
        QVERIFY2(maxDiff <= 2,
                 qPrintable(
                     QString("%1: expected maxChannelDiff <= 2, got %2").arg(label).arg(maxDiff)));
      };

      // 1) GPU skinning (2 joints): sum 0.5 vs normalized sum 1.0.
      QRhiReadbackResult gpuNormRb;
      QRhiReadbackResult gpuHalfRb;
      const auto gpuNormRep =
          renderModel(makeRiggedQuad(2, {0, 1, 0, 0}, {0.6F, 0.4F, 0.0F, 0.0F}), gpuNormRb);
      const auto gpuHalfRep =
          renderModel(makeRiggedQuad(2, {0, 1, 0, 0}, {0.3F, 0.2F, 0.0F, 0.0F}), gpuHalfRb);
      QCOMPARE(gpuNormRep.skinnedDraws.value_or(0), std::size_t(1));
      QCOMPARE(gpuHalfRep.skinnedDraws.value_or(0), std::size_t(1));
      assertParity(gpuNormRb, gpuHalfRb, "gpu-skin-sum-0.5-vs-1.0");

      // 2) GPU skinning degenerate weights (0, negative, NaN) fall back to
      //    (1, 0, 0, 0) on joint 0.
      QRhiReadbackResult gpuJoint0Rb;
      QRhiReadbackResult gpuZeroRb;
      (void)renderModel(makeRiggedQuad(2, {0, 1, 0, 0}, {1.0F, 0.0F, 0.0F, 0.0F}), gpuJoint0Rb);
      (void)renderModel(
          makeRiggedQuad(2, {1, 1, 1, 1},
                         {0.0F, -0.5F, std::numeric_limits<float>::quiet_NaN(), 0.0F}),
          gpuZeroRb);
      assertParity(gpuJoint0Rb, gpuZeroRb, "gpu-skin-degenerate-fallback");

      // 3) CPU fallback (>128 joints): sum 0.5 vs normalized sum 1.0.
      QRhiReadbackResult cpuNormRb;
      QRhiReadbackResult cpuHalfRb;
      const auto cpuNormRep =
          renderModel(makeRiggedQuad(130, {0, 1, 0, 0}, {0.6F, 0.4F, 0.0F, 0.0F}), cpuNormRb);
      const auto cpuHalfRep =
          renderModel(makeRiggedQuad(130, {0, 1, 0, 0}, {0.3F, 0.2F, 0.0F, 0.0F}), cpuHalfRb);
      QCOMPARE(cpuNormRep.skinnedDraws.value_or(1), std::size_t(0));
      QCOMPARE(cpuHalfRep.skinnedDraws.value_or(1), std::size_t(0));
      assertParity(cpuNormRb, cpuHalfRb, "cpu-fallback-skin-sum-0.5-vs-1.0");
      assertParity(gpuNormRb, cpuNormRb, "gpu-vs-cpu-fallback-parity");
    };

    const int testedBackends = runOnGpuBackends(QRhi::Flags{}, runWeightNormOnBackend);
    if (QTest::currentTestFailed()) {
      return;
    }
    if (testedBackends == 0) {
      QSKIP("No real GPU QRhi backend available in this offscreen environment");
    }
  }

  void scene3dInFramePickPreservesDynamicMeshesAndFrameIndex() {
    initializePbrShaders();
    const auto runInFramePickCheck = [&](QRhi *rhi, bool checkPickPixels) {
      constexpr int width = 128;
      constexpr int height = 128;
      const QSize viewportSize(width, height);

      std::unique_ptr<QRhiTexture> colorTex(
          rhi->newTexture(QRhiTexture::RGBA8, viewportSize, 1,
                          QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
      QVERIFY(colorTex->create());
      QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
      std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
      std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
      target->setRenderPassDescriptor(pass.get());
      QVERIFY(target->create());

      // Build a 130-joint model so Scene3D allocates a dynamic CPU-skinned mesh
      // ("dynamic:skin:*"), plus a static box entity to pick.
      auto cpuSkinnedModel = std::make_shared<PreparedModel>();
      ModelMaterial mat;
      mat.color = {0.3F, 0.7F, 0.9F, 1.0F};
      mat.alphaMode = "OPAQUE";
      cpuSkinnedModel->materials.push_back(mat);
      ModelPrimitive prim;
      prim.material = 0;
      const std::array<std::array<float, 3>, 3> tri = {
          {{-0.5F, -0.5F, 0.0F}, {0.5F, -0.5F, 0.0F}, {0.0F, 0.5F, 0.0F}}};
      for (const auto &pos : tri) {
        ModelVertex v;
        v.position = pos;
        v.normal = {0.0F, 0.0F, 1.0F};
        v.joints = {0, 0, 0, 0};
        v.weights = {1.0F, 0.0F, 0.0F, 0.0F};
        prim.vertices.push_back(v);
      }
      prim.indices = {0, 1, 2};
      cpuSkinnedModel->meshes = {{prim}};
      cpuSkinnedModel->nodes.resize(130);
      for (std::size_t i = 0; i < 130; ++i) {
        cpuSkinnedModel->nodes[i].local = identityMatrix();
      }
      cpuSkinnedModel->nodes[0].mesh = 0;
      cpuSkinnedModel->nodes[0].skin = 0;
      cpuSkinnedModel->roots = {0};
      ModelSkin skin;
      for (std::size_t i = 0; i < 130; ++i) {
        skin.joints.push_back(static_cast<int>(i));
        skin.inverseBind.push_back(identityMatrix());
      }
      cpuSkinnedModel->skins.push_back(std::move(skin));

      auto models = std::make_shared<SceneModels3D>();
      (*models)["cpu-rig"] = cpuSkinnedModel;
      auto images = std::make_shared<RenderImages>();
      auto fonts = std::make_shared<RenderFonts>();

      schema::NativeGame3dDocument doc;
      doc.schemaVersion = 5;
      doc.engine = "native-cpp-1";
      doc.dimension = "3d";
      doc.id = "in-frame-pick-doc";
      doc.title = "In-Frame Pick Dynamic Cache";
      doc.revision = 1;
      doc.initialSceneId = "main";

      schema::NativeGameEnvironment3D env;
      env.background = "#080c14";
      env.ambient.color = "#ffffff";
      env.ambient.intensity = 0.8;
      env.shadows.enabled = false;
      env.shadows.mapSize = int64_t(512);
      env.shadows.extent = 10.0;
      env.postProcessing.enabled = true;
      env.postProcessing.toneMapping = "agx";
      env.postProcessing.antialias = "smaa";
      env.postProcessing.exposure = 1.0;

      schema::NativeGameFixedCamera cam;
      cam.position = {0.0, 0.0, 6.0};
      cam.target = {0.0, 0.0, 0.0};
      cam.fov = 45.0;
      cam.near = 0.1;
      cam.far = 100.0;

      schema::NativeFrame3D frame;
      frame.dimension = "3d";
      frame.tick = 1;
      frame.generation = 1;
      frame.sceneId = "main";
      frame.environment = env;
      frame.camera = cam;

      schema::NativeFrameEntity3D box;
      box.id = "pick-target";
      box.transform.position = {0.0, 0.0, 0.0};
      schema::NativeGameVisualPrimitive boxVis;
      boxVis.kind = "primitive";
      boxVis.shape = schema::NativeGameVisualPrimitiveShape::Box;
      boxVis.size = {1.8, 1.8, 1.8};
      boxVis.color = {0.9, 0.3, 0.2, 1.0};
      box.visual = boxVis;
      frame.entities.push_back(box);

      schema::NativeFrameEntity3D rigEntity;
      rigEntity.id = "cpu-rig-entity";
      rigEntity.transform.position = {2.5, 0.0, 0.0};
      schema::NativeFrameEntity3DVisualModel rigVis;
      rigVis.kind = "model";
      rigVis.assetId = "cpu-rig";
      rigEntity.visual = rigVis;
      frame.entities.push_back(rigEntity);

      Scene3D scene;
      QRhiCommandBuffer *cb = nullptr;

      // Frame 1: renderTyped followed by two in-frame picks on the same frame.
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      const RenderReport report1 =
          scene.renderTyped(rhi, cb, target.get(), doc, frame, models, images, fonts);
      const auto allocs1 = report1.dynamicMeshAllocations.value_or(0);
      QCOMPARE(allocs1, std::size_t(1));

      bool hitCalled = false;
      std::optional<std::string> hitId;
      scene.requestPickInFrame(rhi, cb, viewportSize, doc, frame, models, images, width / 2,
                               height / 2, [&](std::optional<std::string> picked) {
                                 hitCalled = true;
                                 hitId = std::move(picked);
                               });
      bool skyCalled = false;
      std::optional<std::string> skyId;
      scene.requestPickInFrame(rhi, cb, viewportSize, doc, frame, models, images, 2, 2,
                               [&](std::optional<std::string> picked) {
                                 skyCalled = true;
                                 skyId = std::move(picked);
                               });
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      rhi->finish();

      QVERIFY(hitCalled);
      QVERIFY(skyCalled);
      if (checkPickPixels) {
        QCOMPARE(hitId, std::optional<std::string>("pick-target"));
        QVERIFY(!skyId.has_value());
      }

      // Frame 2: rendering again must reuse the existing dynamic mesh without
      // any eviction or reallocation from Frame 1's in-frame picks.
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      const RenderReport report2 =
          scene.renderTyped(rhi, cb, target.get(), doc, frame, models, images, fonts);
      QCOMPARE(report2.dynamicMeshAllocations.value_or(0), allocs1);

      // Cache-miss in-frame pick (different entity list, without cpu-rig) must
      // still not increment frameIndex or evict Frame 2's dynamic mesh.
      auto pickOnlyFrame = frame;
      pickOnlyFrame.entities.pop_back();
      bool missCalled = false;
      std::optional<std::string> missHit;
      scene.requestPickInFrame(rhi, cb, viewportSize, doc, pickOnlyFrame, models, images, width / 2,
                               height / 2, [&](std::optional<std::string> picked) {
                                 missCalled = true;
                                 missHit = std::move(picked);
                               });
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      rhi->finish();
      QVERIFY(missCalled);
      if (checkPickPixels) {
        QCOMPARE(missHit, std::optional<std::string>("pick-target"));
      }

      // Frame 3: dynamic mesh from Frame 2 is still cached (zero reallocs).
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      const RenderReport report3 =
          scene.renderTyped(rhi, cb, target.get(), doc, frame, models, images, fonts);
      QCOMPARE(report3.dynamicMeshAllocations.value_or(0), allocs1);
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      rhi->finish();

      // R18 check: Prepass3D readback keeps its own entity-ID table snapshot
      // even when a later frame executes Prepass3D without readback (e.g. GTAO)
      // using a different entity list.
      if (checkPickPixels) {
        scene.setEntityPickingEnabled(true);
        QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
        (void)scene.renderTyped(rhi, cb, target.get(), doc, frame, models, images, fonts);
        QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
        rhi->finish();
        QCOMPARE(scene.pickEntityId(width / 2, height / 2),
                 std::optional<std::string>("pick-target"));

        auto renamedFrame = frame;
        renamedFrame.entities[0].id = "other-entity";
        scene.setEntityPickingEnabled(false);
        scene.setGtaoEnabled(true);
        QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
        (void)scene.renderTyped(rhi, cb, target.get(), doc, renamedFrame, models, images, fonts);
        QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
        rhi->finish();
        QCOMPARE(scene.pickEntityId(width / 2, height / 2),
                 std::optional<std::string>("pick-target"));
      }
    };

    // Always verify dynamic mesh retention on QRhi::Null.
    {
      QRhiNullInitParams nullParams;
      std::unique_ptr<QRhi> nullRhi(QRhi::create(QRhi::Null, &nullParams));
      QVERIFY(bool(nullRhi));
      runInFramePickCheck(nullRhi.get(), false);
      if (QTest::currentTestFailed()) {
        return;
      }
    }

    const int testedBackends =
        runOnGpuBackends(QRhi::Flags{}, [&](QRhi *rhi) { runInFramePickCheck(rhi, true); });
    if (QTest::currentTestFailed()) {
      return;
    }
    if (testedBackends == 0) {
      QSKIP("No real GPU QRhi backend available in this offscreen environment");
    }
  }

  void editorOverlayPass3dGeometryAndGpuRender() {
    initializePbrShaders();
    schema::NativeGame3dDocument doc;
    doc.schemaVersion = 5;
    doc.engine = "native-cpp-1";
    doc.dimension = "3d";
    doc.id = "overlay-test";
    doc.title = "Overlay Test";
    doc.initialSceneId = "main";
    schema::NativeGameFixedCamera cam;
    cam.position = {4.0, 3.0, 6.0};
    cam.target = {0.0, 0.0, 0.0};
    cam.fov = 60.0;
    cam.near = 0.05;
    cam.far = 200.0;
    doc.camera = cam;

    schema::NativeGameEnvironment3D env;
    env.background = "#18202c";
    env.ambient.color = "#ffffff";
    env.ambient.intensity = 0.5;
    env.postProcessing.enabled = true;
    env.postProcessing.toneMapping = "agx";
    env.postProcessing.antialias = "smaa";
    env.postProcessing.exposure = 1.0;

    schema::NativeFrame3D frame;
    frame.tick = 1;
    frame.sceneId = "main";
    frame.environment = env;
    frame.camera = cam;

    schema::NativeFrameEntity3D boxEnt;
    boxEnt.id = "hero";
    boxEnt.transform.position = {0.0, 0.5, 0.0};
    schema::NativeGameVisualPrimitive boxVis;
    boxVis.kind = "primitive";
    boxVis.shape = schema::NativeGameVisualPrimitiveShape::Box;
    boxVis.size = {1.0, 1.0, 1.0};
    boxVis.color = {0.5, 0.6, 0.8, 1.0};
    boxEnt.visual = boxVis;
    schema::NativeGameColliderOption0 boxCol;
    boxCol.shape = schema::NativeGameColliderOption0Shape::Box;
    boxCol.halfExtents = {0.5, 0.5, 0.5};
    boxEnt.collider = boxCol;
    frame.entities.push_back(boxEnt);

    schema::NativeFrameEntity3D sphereEnt;
    sphereEnt.id = "orb";
    sphereEnt.transform.position = {2.0, 1.0, 0.0};
    schema::NativeGameColliderOption0 sphereCol;
    sphereCol.shape = schema::NativeGameColliderOption0Shape::Sphere;
    sphereCol.radius = 0.6;
    sphereEnt.collider = sphereCol;
    schema::NativeGameLight3DPoint ptLight;
    ptLight.kind = "point";
    ptLight.color = "#ffcc66";
    ptLight.intensity = 2.0;
    ptLight.range = 4.0;
    sphereEnt.light3d = ptLight;
    frame.entities.push_back(sphereEnt);

    schema::NativeFrameEntity3D capCamEnt;
    capCamEnt.id = "cam_ent";
    capCamEnt.transform.position = {-2.0, 1.0, 2.0};
    schema::NativeGameColliderOption0 capCol;
    capCol.shape = schema::NativeGameColliderOption0Shape::Capsule;
    capCol.radius = 0.35;
    capCol.halfHeight = 0.6;
    capCol.sensor = true;
    capCamEnt.collider = capCol;
    schema::NativeGameCamera3D camComp;
    camComp.projection.kind = "perspective";
    camComp.projection.fov = 55.0;
    capCamEnt.camera3d = camComp;
    schema::NativeGameLight3DDirectional dirLight;
    dirLight.kind = "directional";
    dirLight.color = "#ffffff";
    dirLight.intensity = 1.0;
    capCamEnt.light3d = dirLight;
    frame.entities.push_back(capCamEnt);

    const QVector3D camPos(4.0F, 3.0F, 6.0F);

    // Mask == 0 produces zero geometry.
    {
      EditorOverlayState noneState;
      const auto geom = EditorOverlayPass3D::buildGeometry(doc, frame, noneState, camPos);
      QVERIFY(geom.empty());
    }

    // Individual overlay bits emit non-empty geometry.
    for (const std::uint32_t bit :
         {OverlayGrid, OverlayColliders, OverlayLights, OverlayCameras, OverlaySelection}) {
      EditorOverlayState st;
      st.mask = bit;
      st.selectedEntityId = "hero";
      const auto geom = EditorOverlayPass3D::buildGeometry(doc, frame, st, camPos);
      QVERIFY(!geom.worldLines.empty());
      QCOMPARE(geom.worldLines.size() % 2, std::size_t(0));
      QVERIFY(geom.gizmoLines.empty());
    }

    // Gizmo modes (translate, rotate, scale) in world and local space.
    for (const std::string &tool : {"translate", "rotate", "scale"}) {
      for (const std::string &space : {"world", "local"}) {
        EditorOverlayState st;
        st.mask = OverlayGizmo;
        st.selectedEntityId = "hero";
        st.transformTool = tool;
        st.coordinateSpace = space;
        st.hoveredAxis = 2;
        const auto geom = EditorOverlayPass3D::buildGeometry(doc, frame, st, camPos);
        QVERIFY(geom.worldLines.empty());
        QVERIFY(!geom.gizmoLines.empty());
        QCOMPARE(geom.gizmoLines.size() % 2, std::size_t(0));
      }
    }

    // Full GPU pass validation (color-only target via Scene3D + depth target
    // direct check).
    const auto runOverlayGpu = [&](QRhi *rhi) {
      constexpr int kW = 128;
      constexpr int kH = 128;
      std::unique_ptr<QRhiTexture> colorTex(
          rhi->newTexture(QRhiTexture::RGBA8, {kW, kH}, 1,
                          QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
      QVERIFY(colorTex->create());
      QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
      std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
      std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
      target->setRenderPassDescriptor(pass.get());
      QVERIFY(target->create());

      auto models = std::make_shared<SceneModels3D>();
      auto images = std::make_shared<RenderImages>();
      auto fonts = std::make_shared<RenderFonts>();

      Scene3D scene;
      QCOMPARE(scene.editorOverlay().mask, OverlayNone);

      QRhiCommandBuffer *cb = nullptr;
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      (void)scene.renderTyped(rhi, cb, target.get(), doc, frame, models, images, fonts);
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      rhi->finish();

      EditorOverlayState fullState;
      fullState.mask = OverlayGrid | OverlayColliders | OverlayLights | OverlayCameras |
                       OverlaySelection | OverlayGizmo;
      fullState.activeSceneId = "main";
      fullState.selectedEntityId = "hero";
      fullState.transformTool = "translate";
      fullState.coordinateSpace = "world";
      fullState.hoveredAxis = 1;
      scene.setEditorOverlay(fullState);
      QCOMPARE(scene.editorOverlay(), fullState);

      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      (void)scene.renderTyped(rhi, cb, target.get(), doc, frame, models, images, fonts);
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      rhi->finish();

      // Also verify depth-tested pipeline path on a target with depth buffer.
      std::unique_ptr<QRhiRenderBuffer> depthRb(
          rhi->newRenderBuffer(QRhiRenderBuffer::DepthStencil, {kW, kH}, 1));
      QVERIFY(depthRb->create());
      QRhiTextureRenderTargetDescription depthRtDesc(QRhiColorAttachment(colorTex.get()));
      depthRtDesc.setDepthStencilBuffer(depthRb.get());
      std::unique_ptr<QRhiTextureRenderTarget> depthTarget(
          rhi->newTextureRenderTarget(depthRtDesc));
      std::unique_ptr<QRhiRenderPassDescriptor> depthPass(
          depthTarget->newCompatibleRenderPassDescriptor());
      depthTarget->setRenderPassDescriptor(depthPass.get());
      QVERIFY(depthTarget->create());

      EditorOverlayPass3D overlayPass;
      QMatrix4x4 view, proj;
      view.lookAt(camPos, {0, 0, 0}, {0, 1, 0});
      proj.perspective(60.0F, 1.0F, 0.05F, 200.0F);
      const QMatrix4x4 vp = rhi->clipSpaceCorrMatrix() * proj * view;

      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      QRhiResourceUpdateBatch *u = rhi->nextResourceUpdateBatch();
      QVERIFY(
          overlayPass.prepare(rhi, depthTarget.get(), u, vp, camPos, doc, frame, fullState, true));
      cb->beginPass(depthTarget.get(), Qt::black, {1.0F, 0}, u);
      overlayPass.recordDraw(cb, {kW, kH});
      cb->endPass();
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      rhi->finish();
      overlayPass.releaseResources();
    };

    {
      QRhiNullInitParams nullParams;
      std::unique_ptr<QRhi> nullRhi(QRhi::create(QRhi::Null, &nullParams));
      QVERIFY(bool(nullRhi));
      runOverlayGpu(nullRhi.get());
      if (QTest::currentTestFailed()) {
        return;
      }
    }

    const int testedBackends =
        runOnGpuBackends(QRhi::Flags{}, [&](QRhi *rhi) { runOverlayGpu(rhi); });
    if (QTest::currentTestFailed()) {
      return;
    }
    if (testedBackends == 0) {
      QSKIP("No real GPU QRhi backend available in this offscreen environment");
    }
  }

  void scene2dEditorOverlayVertexBudgetAndZeroOverhead() {
    QRhiNullInitParams nullParams;
    std::unique_ptr<QRhi> rhi(QRhi::create(QRhi::Null, &nullParams));
    QVERIFY(bool(rhi));

    std::unique_ptr<QRhiTexture> colorTex(
        rhi->newTexture(QRhiTexture::RGBA8, {128, 128}, 1, QRhiTexture::RenderTarget));
    QVERIFY(colorTex->create());
    QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
    std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
    std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
    target->setRenderPassDescriptor(pass.get());
    QVERIFY(target->create());

    QImage tex(2, 2, QImage::Format_RGBA8888_Premultiplied);
    tex.fill(Qt::white);
    auto images = std::make_shared<RenderImages>();
    images->emplace("heroTex", tex);

    schema::NativeGame2dDocument doc;
    doc.schemaVersion = 5;
    doc.engine = "native-cpp-1";
    doc.dimension = "2d";
    doc.id = "ov2d";
    doc.title = "Overlay 2D";
    doc.initialSceneId = "main";
    doc.camera2d = schema::NativeGame2dEntityCamera2d{.zoom = 1.0, .width = 10.0, .height = 10.0};
    schema::NativeGame2dAsset asset;
    asset.id = "heroTex";
    asset.kind = schema::NativeGameAssetKind::Image;
    doc.assets.push_back(asset);
    schema::NativeGame2dScene sc;
    sc.id = "main";
    doc.scenes.push_back(sc);

    schema::NativeFrame2D frame;
    frame.tick = 1;
    frame.sceneId = "main";
    schema::NativeFrameEntity2D ent;
    ent.id = "player";
    ent.transform = {.x = 0.0, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
    schema::NativeGame2dEntitySprite sp;
    sp.assetId = "heroTex";
    sp.width = 1.0;
    sp.height = 1.0;
    ent.sprite = sp;
    ent.collider2d = schema::NativeGame2dEntityCollider2d{.width = 1.2, .height = 1.2};
    ent.light2d = schema::NativeGame2dEntityLight2d{
        .color = "#ffdd88", .intensity = 1.0, .radius = 2.0, .falloff = 1.0};
    ent.camera2d = schema::NativeGame2dEntityCamera2d{.zoom = 1.0, .width = 6.0, .height = 4.0};
    frame.entities.push_back(ent);

    Scene2D scene2d;
    const auto renderOnce = [&](RenderReport &out) {
      QRhiCommandBuffer *cb = nullptr;
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      out = scene2d.renderTyped(rhi.get(), cb, target.get(), doc, frame, images);
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
    };

    // Baseline: mask == 0.
    RenderReport baseReport;
    renderOnce(baseReport);
    QCOMPARE(baseReport.drawCalls, std::size_t(1)); // 1 sprite (empty HUD skipped)
    QCOMPARE(baseReport.vertices.value_or(0), std::size_t(6));

    // Overlays enabled: extra vertices emitted in a single batched draw call.
    EditorOverlayState ov;
    ov.mask = OverlayGrid | OverlayColliders | OverlayLights | OverlayCameras | OverlaySelection |
              OverlayGizmo;
    ov.selectedEntityId = "player";
    ov.transformTool = "translate";
    ov.hoveredAxis = 1;
    scene2d.setEditorOverlay(ov);
    RenderReport ovReport;
    renderOnce(ovReport);
    QVERIFY(ovReport.vertices.value_or(0) > baseReport.vertices.value_or(0));
    QCOMPARE(ovReport.drawCalls, baseReport.drawCalls + 1);

    // Turning mask back to 0 restores exact zero-overhead baseline.
    scene2d.setEditorOverlay(EditorOverlayState{});
    RenderReport restoredReport;
    renderOnce(restoredReport);
    QCOMPARE(restoredReport.drawCalls, baseReport.drawCalls);
    QCOMPARE(restoredReport.vertices.value_or(0), baseReport.vertices.value_or(0));
  }

  void gameViewportGizmoHitTestAndCameraBasis() {
    GameViewport viewport;
    viewport.setSize({800, 600});

    // Safe defaults before any 3D document is loaded.
    QCOMPARE(viewport.cameraRightAxis(), QVector3D(1.0F, 0.0F, 0.0F));
    QCOMPARE(viewport.cameraUpAxis(), QVector3D(0.0F, 1.0F, 0.0F));
    QCOMPARE(viewport.cameraForwardAxis(), QVector3D(0.0F, 0.0F, -1.0F));

    schema::NativeGame3dDocument doc;
    doc.schemaVersion = 5;
    doc.engine = "native-cpp-1";
    doc.dimension = "3d";
    doc.id = "hit-test";
    doc.title = "Hit Test";
    doc.initialSceneId = "main";
    schema::NativeGameFixedCamera cam;
    cam.position = {4.0, 3.0, 6.0};
    cam.target = {0.0, 0.0, 0.0};
    cam.fov = 60.0;
    cam.near = 0.05;
    cam.far = 200.0;
    doc.camera = cam;

    auto mailbox = std::make_shared<FrameMailbox>();
    schema::NativeFrame3D frame;
    frame.tick = 1;
    frame.sceneId = "main";
    frame.camera = cam;
    schema::NativeFrameEntity3D ent;
    ent.id = "target";
    ent.transform.position = {0.0, 0.0, 0.0};
    frame.entities.push_back(ent);
    mailbox->publishTyped(frame);

    viewport.setDocumentTyped(doc);
    viewport.setMailbox(mailbox);

    // Camera basis must be orthonormal and point from eye toward target.
    const QVector3D right = viewport.cameraRightAxis();
    const QVector3D up = viewport.cameraUpAxis();
    const QVector3D fwd = viewport.cameraForwardAxis();
    QVERIFY(std::abs(right.length() - 1.0F) < 1e-4F);
    QVERIFY(std::abs(up.length() - 1.0F) < 1e-4F);
    QVERIFY(std::abs(fwd.length() - 1.0F) < 1e-4F);
    QVERIFY(std::abs(QVector3D::dotProduct(right, up)) < 1e-4F);
    QVERIFY(std::abs(QVector3D::dotProduct(right, fwd)) < 1e-4F);
    QVERIFY(std::abs(QVector3D::dotProduct(up, fwd)) < 1e-4F);
    const QVector3D expectedFwd = (QVector3D(0, 0, 0) - QVector3D(4, 3, 6)).normalized();
    QVERIFY((fwd - expectedFwd).length() < 1e-4F);

    // No gizmo active -> hitTestGizmoAxis returns 0.
    QCOMPARE(viewport.hitTestGizmoAxis(400.0F, 300.0F), 0);

    EditorOverlayState overlay;
    overlay.mask = OverlayGizmo | OverlaySelection;
    overlay.selectedEntityId = "target";
    overlay.transformTool = "translate";
    overlay.coordinateSpace = "world";
    viewport.setEditorOverlay(overlay);

    // Project expected X/Y/Z axis tips using the exact camera view-projection.
    const QVector3D eye(4.0F, 3.0F, 6.0F);
    QMatrix4x4 view, proj;
    view.lookAt(eye, {0, 0, 0}, {0, 1, 0});
    proj.perspective(60.0F, 800.0F / 600.0F, 0.05F, 200.0F);
    const QMatrix4x4 vp = proj * view;
    const auto basis = EditorOverlayPass3D::computeGizmoBasis(frame, overlay, eye);
    QVERIFY(basis.has_value());
    const auto toScreen = [&](const QVector3D &p) -> QPointF {
      const QVector4D clip = vp * QVector4D(p, 1.0F);
      return QPointF(((clip.x() / clip.w()) * 0.5F + 0.5F) * 800.0F,
                     (0.5F - (clip.y() / clip.w()) * 0.5F) * 600.0F);
    };

    const QPointF tipX = toScreen(basis->origin + basis->axisX * basis->scale);
    const QPointF tipY = toScreen(basis->origin + basis->axisY * basis->scale);
    const QPointF tipZ = toScreen(basis->origin + basis->axisZ * basis->scale);
    QCOMPARE(viewport.hitTestGizmoAxis(float(tipX.x()), float(tipX.y())), 1);
    QCOMPARE(viewport.hitTestGizmoAxis(float(tipY.x()), float(tipY.y())), 2);
    QCOMPARE(viewport.hitTestGizmoAxis(float(tipZ.x()), float(tipZ.y())), 3);
    QCOMPARE(viewport.hitTestGizmoAxis(5.0F, 5.0F), 0);

    // 2D gizmo hit test (X and Y axes).
    schema::NativeGame2dDocument doc2d;
    doc2d.schemaVersion = 5;
    doc2d.engine = "native-cpp-1";
    doc2d.dimension = "2d";
    doc2d.id = "hit2d";
    doc2d.title = "Hit 2D";
    doc2d.initialSceneId = "main";
    doc2d.camera2d = schema::NativeGame2dEntityCamera2d{.zoom = 1.0, .width = 12.0, .height = 9.0};
    schema::NativeFrame2D frame2d;
    frame2d.tick = 1;
    frame2d.sceneId = "main";
    schema::NativeFrameEntity2D ent2d;
    ent2d.id = "hero2d";
    ent2d.transform = {.x = 0.0, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
    frame2d.entities.push_back(ent2d);
    mailbox->publishTyped(frame2d);
    viewport.setDocumentTyped(doc2d);

    EditorOverlayState overlay2d;
    overlay2d.mask = OverlayGizmo;
    overlay2d.selectedEntityId = "hero2d";
    overlay2d.transformTool = "translate";
    overlay2d.coordinateSpace = "world";
    viewport.setEditorOverlay(overlay2d);

    // Origin is at (400, 300); +X extends right, +Y extends up on screen.
    QCOMPARE(viewport.hitTestGizmoAxis(450.0F, 300.0F), 1);
    QCOMPARE(viewport.hitTestGizmoAxis(400.0F, 250.0F), 2);
    QCOMPARE(viewport.hitTestGizmoAxis(10.0F, 10.0F), 0);
  }

  void scene2dFailedFrameReleasesBatchAndRecoversTextures() {
    const auto runCheck = [&](QRhi *rhi, bool checkPixels) {
      constexpr int kW = 64;
      constexpr int kH = 64;
      std::unique_ptr<QRhiTexture> colorTex(
          rhi->newTexture(QRhiTexture::RGBA8, {kW, kH}, 1,
                          QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
      QVERIFY(colorTex->create());
      QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
      std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
      std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
      target->setRenderPassDescriptor(pass.get());
      QVERIFY(target->create());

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
      const auto sampleRgba = [&](const QRhiReadbackResult &rb,
                                  int px, int py) -> std::array<std::uint8_t, 4> {
        const int h = rb.pixelSize.height();
        const int texY = rhi->isYUpInFramebuffer() ? (h - 1 - py) : py;
        const std::size_t rowBytes =
            static_cast<std::size_t>(rb.data.size()) / static_cast<std::size_t>(h);
        const std::size_t off =
            static_cast<std::size_t>(texY) * rowBytes + static_cast<std::size_t>(px) * 4U;
        const auto *raw = reinterpret_cast<const std::uint8_t *>(rb.data.constData() + off);
        return {raw[0], raw[1], raw[2], raw[3]};
      };

      QImage greenImg(4, 4, QImage::Format_RGBA8888_Premultiplied);
      greenImg.fill(QColor(0, 255, 0, 255));
      auto images = std::make_shared<RenderImages>();
      images->emplace("atlas", greenImg);

      schema::NativeGame2dDocument doc;
      doc.schemaVersion = 5;
      doc.engine = "native-cpp-1";
      doc.dimension = "2d";
      doc.id = "recovery-2d";
      doc.title = "Recovery 2D";
      doc.initialSceneId = "main";
      doc.camera2d = schema::NativeGame2dEntityCamera2d{.zoom = 1.0, .width = 4.0, .height = 4.0};
      schema::NativeGame2dAsset asset;
      asset.id = "atlas";
      asset.kind = schema::NativeGameAssetKind::Image;
      doc.assets.push_back(asset);
      schema::NativeGame2dScene sc;
      sc.id = "main";
      doc.scenes.push_back(sc);

      schema::NativeFrame2D validFrame;
      validFrame.tick = 1;
      validFrame.sceneId = "main";
      schema::NativeFrameEntity2D ent;
      ent.id = "quad";
      ent.transform = {.x = 0.0, .y = 0.0, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
      schema::NativeGame2dEntitySprite sp;
      sp.assetId = "atlas";
      sp.width = 4.0;
      sp.height = 4.0;
      sp.unlit = true;
      ent.sprite = sp;
      validFrame.entities.push_back(ent);

      // 1) Failed first frame after image surface staging must release its
      // QRhiResourceUpdateBatch back to QRhi's pool and roll back the cached
      // image surfaces so a subsequent frame with the same RenderImages pointer
      // re-uploads and renders valid pixels.
      Scene2D scene2d;
      const std::size_t initialPoolCapacity = countAvailableBatches();
      QVERIFY(initialPoolCapacity > 0);

      for (int attempt = 0; attempt < 80; ++attempt) {
        auto badDoc = doc;
        auto badFrame = validFrame;
        const int mode = attempt % 4;
        if (mode == 0) {
          badFrame.entities[0].sprite->frame =
              schema::NativeGame2dEntitySpriteFrame{.x = 2, .y = 0, .width = 4, .height = 2};
        } else if (mode == 1) {
          badFrame.entities[0].sprite->assetId = "missing";
        } else if (mode == 2) {
          badFrame.entities[0].parentId = "nonexistent";
        } else {
          schema::NativeGame2dSceneLighting lighting;
          for (int l = 0; l < 33; ++l) {
            lighting.points.push_back({.x = 0.0,
                                       .y = 0.0,
                                       .color = "#ffffff",
                                       .intensity = 1.0,
                                       .radius = 1.0,
                                       .falloff = 1.0});
          }
          badDoc.lighting = lighting;
        }
        QRhiCommandBuffer *cb = nullptr;
        QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
        bool threw = false;
        try {
          (void)scene2d.renderTyped(rhi, cb, target.get(), badDoc, badFrame, images);
        } catch (const Error &) {
          threw = true;
        }
        QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
        QVERIFY(threw);
      }
      QCOMPARE(countAvailableBatches(), initialPoolCapacity);

      // Render valid frame reusing the exact same `images` shared_ptr.
      const auto renderAndRead = [&](Scene2D &renderer, const schema::NativeGame2dDocument &d,
                                     const schema::NativeFrame2D &f,
                                     QRhiReadbackResult &rb) -> RenderReport {
        QRhiCommandBuffer *cb = nullptr;
        if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess) {
          throw Error("render", "beginOffscreenFrame failed");
        }
        const RenderReport r = renderer.renderTyped(rhi, cb, target.get(), d, f, images);
        if (checkPixels) {
          ResourceUpdateBatchGuard rbBatch(rhi->nextResourceUpdateBatch());
          rbBatch->readBackTexture(QRhiReadbackDescription(colorTex.get()), &rb);
          cb->resourceUpdate(rbBatch.take());
        }
        if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) {
          throw Error("render", "endOffscreenFrame failed");
        }
        rhi->finish();
        return r;
      };

      QRhiReadbackResult recoveredRb;
      const RenderReport recoveredReport = renderAndRead(scene2d, doc, validFrame, recoveredRb);
      QCOMPARE(recoveredReport.entitiesRendered, std::size_t(1));
      QCOMPARE(recoveredReport.drawCalls, std::size_t(1));

      if (checkPixels) {
        Scene2D cleanScene2d;
        QRhiReadbackResult cleanRb;
        (void)renderAndRead(cleanScene2d, doc, validFrame, cleanRb);
        QCOMPARE(recoveredRb.data, cleanRb.data);
        const auto center = sampleRgba(recoveredRb, kW / 2, kH / 2);
        QVERIFY2(center[1] > 200 && center[0] < 30 && center[2] < 30,
                 "Recovered 2D sprite texture must render bright green after prior failed frame");
      }

      // 2) Failed frame after staging the lazily-created "\1overlay" surface
      // (OverlayGrid + >32 point lights) must roll back "\1overlay" so the next
      // valid frame with overlays enabled re-uploads and renders cleanly.
      EditorOverlayState gridOverlay;
      gridOverlay.mask = OverlayGrid;
      scene2d.setEditorOverlay(gridOverlay);

      schema::NativeFrame2D emptyFrame;
      emptyFrame.tick = 2;
      emptyFrame.sceneId = "main";
      auto tooManyLightsDoc = doc;
      schema::NativeGame2dSceneLighting overflowLights;
      for (int l = 0; l < 33; ++l) {
        overflowLights.points.push_back({.x = 0.0,
                                         .y = 0.0,
                                         .color = "#ffffff",
                                         .intensity = 1.0,
                                         .radius = 1.0,
                                         .falloff = 1.0});
      }
      tooManyLightsDoc.lighting = overflowLights;
      {
        QRhiCommandBuffer *cb = nullptr;
        QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
        bool threw = false;
        try {
          (void)scene2d.renderTyped(rhi, cb, target.get(), tooManyLightsDoc, emptyFrame, images);
        } catch (const Error &e) {
          threw = (e.code == "resource_limit");
        }
        QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
        QVERIFY(threw);
        QCOMPARE(countAvailableBatches(), initialPoolCapacity);
      }

      QRhiReadbackResult overlayRecoveredRb;
      const RenderReport ovRep = renderAndRead(scene2d, doc, emptyFrame, overlayRecoveredRb);
      QCOMPARE(ovRep.drawCalls, std::size_t(1)); // 1 overlay batch (empty HUD skipped)
      if (checkPixels) {
        Scene2D cleanOverlay2d;
        cleanOverlay2d.setEditorOverlay(gridOverlay);
        QRhiReadbackResult cleanOverlayRb;
        (void)renderAndRead(cleanOverlay2d, doc, emptyFrame, cleanOverlayRb);
        QCOMPARE(overlayRecoveredRb.data, cleanOverlayRb.data);
        const auto xAxisPx = sampleRgba(overlayRecoveredRb, kW * 3 / 4, kH / 2);
        QVERIFY2(xAxisPx[0] > 120 && xAxisPx[0] > xAxisPx[1] + 40,
                 "Recovered 2D overlay surface must render visible red X axis");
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

    const int testedBackends =
        runOnGpuBackends(QRhi::Flags{}, [&](QRhi *rhi) { runCheck(rhi, true); });
    if (QTest::currentTestFailed()) {
      return;
    }
    if (testedBackends == 0) {
      QSKIP("No real GPU QRhi backend available in this offscreen environment");
    }
  }

  void scene3dFailedFrameRollsBackCachesAndRecoversGpuResources() {
    initializePbrShaders();
    const auto encodeSolidPng = [](QColor color) -> std::vector<std::uint8_t> {
      QImage img(4, 4, QImage::Format_RGBA8888);
      img.fill(color);
      QByteArray encoded;
      QBuffer buffer(&encoded);
      buffer.open(QIODevice::WriteOnly);
      img.save(&buffer, "PNG");
      return std::vector<std::uint8_t>(encoded.begin(), encoded.end());
    };

    const auto makeQuadModel = [&](const std::vector<std::uint8_t> &pngBytes) {
      auto model = std::make_shared<PreparedModel>();
      if (!pngBytes.empty()) {
        ModelImage img;
        img.bytes = pngBytes;
        model->images.push_back(std::move(img));
      }
      ModelMaterial mat;
      mat.color = {1.0F, 1.0F, 1.0F, 1.0F};
      mat.metallic = 0.0F;
      mat.roughness = 0.9F;
      mat.doubleSided = true;
      mat.image = pngBytes.empty() ? -1 : 0;
      model->materials.push_back(mat);

      ModelPrimitive prim;
      prim.material = 0;
      const std::array<std::array<float, 3>, 4> pos = {
          {{-1.5F, -1.5F, 0.0F}, {1.5F, -1.5F, 0.0F}, {1.5F, 1.5F, 0.0F}, {-1.5F, 1.5F, 0.0F}}};
      const std::array<std::array<float, 2>, 4> uv = {
          {{0.0F, 0.0F}, {1.0F, 0.0F}, {1.0F, 1.0F}, {0.0F, 1.0F}}};
      for (std::size_t i = 0; i < 4; ++i) {
        ModelVertex v;
        v.position = pos[i];
        v.normal = {0.0F, 0.0F, 1.0F};
        v.uv = uv[i];
        prim.vertices.push_back(v);
      }
      prim.indices = {0, 1, 2, 0, 2, 3};
      model->meshes = {{prim}};
      ModelNode node;
      node.local = identityMatrix();
      node.mesh = 0;
      model->nodes = {node};
      model->roots = {0};
      return model;
    };

    const auto makeSkinnedModel = [](std::size_t jointCount) {
      auto model = std::make_shared<PreparedModel>();
      ModelMaterial mat;
      mat.color = {0.8F, 0.8F, 0.8F, 1.0F};
      mat.doubleSided = true;
      model->materials.push_back(mat);
      ModelPrimitive prim;
      prim.material = 0;
      for (const auto &p : std::array<std::array<float, 3>, 3>{
               {{-0.5F, -0.5F, 0.0F}, {0.5F, -0.5F, 0.0F}, {0.0F, 0.5F, 0.0F}}}) {
        ModelVertex v;
        v.position = p;
        v.normal = {0.0F, 0.0F, 1.0F};
        v.joints = {0, 0, 0, 0};
        v.weights = {1.0F, 0.0F, 0.0F, 0.0F};
        prim.vertices.push_back(v);
      }
      prim.indices = {0, 1, 2};
      model->meshes = {{prim}};
      ModelSkin skin;
      for (std::size_t j = 0; j < jointCount; ++j) {
        ModelNode node;
        node.local = identityMatrix();
        if (j == 0) {
          node.mesh = 0;
          node.skin = 0;
        }
        model->nodes.push_back(node);
        skin.joints.push_back(static_cast<int>(j));
        skin.inverseBind.push_back(identityMatrix());
      }
      model->roots = {0};
      model->skins.push_back(std::move(skin));
      return model;
    };

    const auto runCheck = [&](QRhi *rhi, bool checkPixels) {
      constexpr int kW = 64;
      constexpr int kH = 64;
      const QSize viewportSize(kW, kH);

      std::unique_ptr<QRhiTexture> colorTex(
          rhi->newTexture(QRhiTexture::RGBA8, viewportSize, 1,
                          QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
      QVERIFY(colorTex->create());
      QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
      std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
      std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
      target->setRenderPassDescriptor(pass.get());
      QVERIFY(target->create());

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
      const auto sampleRgba = [&](const QRhiReadbackResult &rb,
                                  int px, int py) -> std::array<std::uint8_t, 4> {
        const int h = rb.pixelSize.height();
        const int texY = rhi->isYUpInFramebuffer() ? (h - 1 - py) : py;
        const std::size_t rowBytes =
            static_cast<std::size_t>(rb.data.size()) / static_cast<std::size_t>(h);
        const std::size_t off =
            static_cast<std::size_t>(texY) * rowBytes + static_cast<std::size_t>(px) * 4U;
        const auto *raw = reinterpret_cast<const std::uint8_t *>(rb.data.constData() + off);
        return {raw[0], raw[1], raw[2], raw[3]};
      };

      auto models = std::make_shared<SceneModels3D>();
      (*models)["red-quad"] = makeQuadModel(encodeSolidPng(QColor(240, 20, 20, 255)));
      (*models)["gpu-rig"] = makeSkinnedModel(2);
      (*models)["cpu-rig"] = makeSkinnedModel(130);

      auto images = std::make_shared<RenderImages>();
      QImage blueDecal(4, 4, QImage::Format_RGBA8888_Premultiplied);
      blueDecal.fill(QColor(20, 40, 240, 255));
      images->emplace("decal-blue", blueDecal);
      auto fonts = std::make_shared<RenderFonts>();

      schema::NativeGame3dDocument doc;
      doc.schemaVersion = 5;
      doc.engine = "native-cpp-1";
      doc.dimension = "3d";
      doc.id = "recovery-3d";
      doc.title = "Recovery 3D";
      doc.revision = 1;
      doc.initialSceneId = "main";

      schema::NativeGameEnvironment3D env;
      env.background = "#10141c";
      env.ambient.color = "#ffffff";
      env.ambient.intensity = 1.0;
      env.shadows.enabled = false;
      env.postProcessing.enabled = true;
      env.postProcessing.toneMapping = "agx";
      env.postProcessing.antialias = "smaa";
      env.postProcessing.exposure = 1.0;

      schema::NativeGameFixedCamera cam;
      cam.position = {0.0, 0.0, 4.0};
      cam.target = {0.0, 0.0, 0.0};
      cam.fov = 45.0;
      cam.near = 0.1;
      cam.far = 100.0;

      auto makeBaseFrame = [&](std::int64_t tick) {
        schema::NativeFrame3D f;
        f.dimension = "3d";
        f.tick = tick;
        f.generation = 1;
        f.sceneId = "main";
        f.environment = env;
        f.camera = cam;
        return f;
      };

      const auto renderAndRead = [&](Scene3D &renderer, const schema::NativeFrame3D &f,
                                     QRhiReadbackResult &rb) -> RenderReport {
        QRhiCommandBuffer *cb = nullptr;
        if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess) {
          throw Error("render", "beginOffscreenFrame failed");
        }
        const RenderReport r =
            renderer.renderTyped(rhi, cb, target.get(), doc, f, models, images, fonts);
        if (checkPixels) {
          ResourceUpdateBatchGuard rbBatch(rhi->nextResourceUpdateBatch());
          rbBatch->readBackTexture(QRhiReadbackDescription(colorTex.get()), &rb);
          cb->resourceUpdate(rbBatch.take());
        }
        if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) {
          throw Error("render", "endOffscreenFrame failed");
        }
        rhi->finish();
        return r;
      };

      // (A) Default textures ("white", "normal", DFG LUT, whiteAo) rollback:
      // Frame 1 fails immediately after syncAssetCaches + uploadDefaultDfgIfNeeded
      // because frame.environment is missing. Frame 2 must re-upload all default
      // textures and produce bit-identical output to a clean Scene3D.
      {
        Scene3D scene;
        const std::size_t initialPoolCapacity = countAvailableBatches();
        QVERIFY(initialPoolCapacity > 0);

        auto noEnvFrame = makeBaseFrame(1);
        noEnvFrame.environment.reset();
        {
          QRhiCommandBuffer *cb = nullptr;
          QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
          bool threw = false;
          try {
            (void)scene.renderTyped(rhi, cb, target.get(), doc, noEnvFrame, models, images, fonts);
          } catch (const Error &e) {
            threw = (e.code == "render");
          }
          QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
          QVERIFY(threw);
          QCOMPARE(countAvailableBatches(), initialPoolCapacity);
        }

        auto litFrame = makeBaseFrame(2);
        litFrame.environment->sky = schema::NativeGameEnvironment3DSkyProcedural{
            .kind = "procedural", .turbidity = 2.0, .rayleigh = 1.0, .groundColor = "#303030"};
        schema::NativeFrameEntity3D sun;
        sun.id = "sun";
        sun.transform.position = {0.0, 2.0, 4.0};
        schema::NativeGameLight3DDirectional dirLight;
        dirLight.kind = "directional";
        dirLight.color = "#ffffff";
        dirLight.intensity = 2.0;
        dirLight.castShadow = false;
        sun.light3d = dirLight;
        schema::NativeFrameEntity3D metallicBox;
        metallicBox.id = "metal-box";
        schema::NativeGameVisualPrimitive boxVis;
        boxVis.kind = "primitive";
        boxVis.shape = schema::NativeGameVisualPrimitiveShape::Box;
        boxVis.size = {2.2, 2.2, 2.2};
        schema::NativeGameMaterial3D mat;
        mat.color = "#e0a060";
        mat.metalness = 0.8;
        mat.roughness = 0.25;
        boxVis.material = mat;
        metallicBox.visual = boxVis;
        litFrame.entities = {sun, metallicBox};

        QRhiReadbackResult recoveredRb;
        const RenderReport rep = renderAndRead(scene, litFrame, recoveredRb);
        QCOMPARE(rep.entitiesRendered, std::size_t(1));
        if (checkPixels) {
          Scene3D cleanScene;
          QRhiReadbackResult cleanRb;
          (void)renderAndRead(cleanScene, litFrame, cleanRb);
          QCOMPARE(recoveredRb.data, cleanRb.data);
          const auto center = sampleRgba(recoveredRb, kW / 2, kH / 2);
          QVERIFY2(int(center[0]) + int(center[1]) + int(center[2]) > 80,
                   "Recovered Scene3D default textures/DFG must shade metallic box visibly");
        }
      }

      // (B) Static mesh, GPU-skinned mesh, CPU-skinned dynamic mesh, primitive
      // mesh, and embedded material texture rollback on failed frame.
      {
        Scene3D scene;
        const std::size_t initialPoolCapacity = countAvailableBatches();
        QVERIFY(initialPoolCapacity > 0);

        auto failFrame = makeBaseFrame(10);
        schema::NativeFrameEntity3D redEnt;
        redEnt.id = "red-ent";
        schema::NativeFrameEntity3DVisualModel redVis;
        redVis.kind = "model";
        redVis.assetId = "red-quad";
        redEnt.visual = redVis;

        schema::NativeFrameEntity3D gpuRigEnt;
        gpuRigEnt.id = "gpu-rig-ent";
        gpuRigEnt.transform.position = {3.0, 0.0, 0.0};
        schema::NativeFrameEntity3DVisualModel gpuRigVis;
        gpuRigVis.kind = "model";
        gpuRigVis.assetId = "gpu-rig";
        gpuRigEnt.visual = gpuRigVis;

        schema::NativeFrameEntity3D cpuRigEnt;
        cpuRigEnt.id = "cpu-rig-ent";
        cpuRigEnt.transform.position = {-3.0, 0.0, 0.0};
        schema::NativeFrameEntity3DVisualModel cpuRigVis;
        cpuRigVis.kind = "model";
        cpuRigVis.assetId = "cpu-rig";
        cpuRigEnt.visual = cpuRigVis;

        schema::NativeFrameEntity3D boxEnt;
        boxEnt.id = "box-ent";
        boxEnt.transform.position = {0.0, 0.0, -2.0};
        schema::NativeGameVisualPrimitive boxVis;
        boxVis.kind = "primitive";
        boxVis.shape = schema::NativeGameVisualPrimitiveShape::Box;
        boxVis.size = {2.0, 2.0, 0.5};
        boxEnt.visual = boxVis;

        schema::NativeFrameEntity3D badDecal;
        badDecal.id = "bad-decal";
        badDecal.transform.position = {0.0, 0.0, 0.0};
        schema::NativeGameDecal3D decalComp;
        decalComp.assetId = "missing-decal";
        decalComp.receiverId = "red-ent";
        decalComp.size = {.x = 2.0, .y = 2.0, .z = 2.0};
        badDecal.decal3d = decalComp;

        failFrame.entities = {redEnt, gpuRigEnt, cpuRigEnt, boxEnt, badDecal};
        {
          QRhiCommandBuffer *cb = nullptr;
          QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
          bool threw = false;
          try {
            (void)scene.renderTyped(rhi, cb, target.get(), doc, failFrame, models, images, fonts);
          } catch (const Error &e) {
            threw = (e.code == "asset");
          }
          QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
          QVERIFY(threw);
          QCOMPARE(countAvailableBatches(), initialPoolCapacity);
        }

        // Empty valid frame with the exact same `models` & `images` must show
        // zero retained meshes and only the 2 default textures ("white", "normal").
        QRhiReadbackResult emptyRb;
        const RenderReport emptyRep = renderAndRead(scene, makeBaseFrame(11), emptyRb);
        QCOMPARE(emptyRep.sceneMeshCount.value_or(99), std::size_t(0));
        QCOMPARE(emptyRep.meshBytes.value_or(99), std::size_t(0));
        QCOMPARE(emptyRep.sceneImageTextureCount.value_or(99), std::size_t(2));

        // Now render the red textured quad cleanly: both its mesh and embedded
        // red texture must be re-uploaded and match a clean Scene3D.
        auto redFrame = makeBaseFrame(12);
        redFrame.entities = {redEnt};
        QRhiReadbackResult redRb;
        const RenderReport redRep = renderAndRead(scene, redFrame, redRb);
        QCOMPARE(redRep.entitiesRendered, std::size_t(1));
        QCOMPARE(redRep.sceneMeshCount.value_or(0), std::size_t(1));
        QCOMPARE(redRep.sceneImageTextureCount.value_or(0), std::size_t(3));
        if (checkPixels) {
          Scene3D cleanScene;
          QRhiReadbackResult cleanRedRb;
          (void)renderAndRead(cleanScene, redFrame, cleanRedRb);
          QCOMPARE(redRb.data, cleanRedRb.data);
          const auto center = sampleRgba(redRb, kW / 2, kH / 2);
          QVERIFY2(center[0] > 150 && center[0] > center[1] + 60 && center[0] > center[2] + 60,
                   "Recovered 3D textured mesh must render bright red after prior failed frame");
        }
      }

      // (C) Decal texture, decal/particle dynamic meshes, and Effects3D
      // particle cache rollback when ShadowPass3D::plan throws after staging.
      {
        Scene3D scene;
        QRhiReadbackResult initRb;
        (void)renderAndRead(scene, makeBaseFrame(20), initRb);
        const std::size_t initialPoolCapacity = countAvailableBatches();
        QVERIFY(initialPoolCapacity > 0);

        auto makeParticleSample = [](const std::string &id, bool meshParticle) {
          schema::NativeGameParticleSample p;
          p.entityId = id;
          p.emitterId = "em";
          p.position = {0.0, 0.0, 0.0};
          p.velocity = {0.0, 1.0, 0.0};
          p.size = 3.0;
          p.opacity = 1.0;
          p.color = {0.1, 0.95, 0.15};
          p.unlit = true;
          if (meshParticle) {
            schema::NativeGameParticleRenderMesh mr;
            mr.kind = "mesh";
            mr.shape = "tetrahedron";
            mr.align = "world";
            p.render = mr;
          } else {
            schema::NativeGameParticleRenderBillboard bb;
            bb.kind = "billboard";
            p.render = bb;
          }
          return p;
        };

        auto failShadowFrame = makeBaseFrame(21);
        failShadowFrame.environment->shadows.enabled = true;
        schema::NativeFrameEntity3D sun1;
        sun1.id = "sun-1";
        schema::NativeGameLight3DDirectional d1;
        d1.kind = "directional";
        d1.color = "#ffffff";
        d1.intensity = 1.0;
        d1.castShadow = true;
        sun1.light3d = d1;
        schema::NativeFrameEntity3D sun2 = sun1;
        sun2.id = "sun-2";

        schema::NativeFrameEntity3D receiver;
        receiver.id = "receiver";
        receiver.transform.position = {0.0, 0.0, 0.0};
        schema::NativeFrameEntity3DVisualModel recVis;
        recVis.kind = "model";
        recVis.assetId = "red-quad";
        receiver.visual = recVis;

        schema::NativeFrameEntity3D decalEnt;
        decalEnt.id = "ok-decal";
        decalEnt.transform.position = {0.0, 0.0, 0.0};
        schema::NativeGameDecal3D decalComp;
        decalComp.assetId = "decal-blue";
        decalComp.receiverId = "receiver";
        decalComp.size = {.x = 2.0, .y = 2.0, .z = 2.0};
        decalEnt.decal3d = decalComp;

        failShadowFrame.entities = {sun1, sun2, receiver, decalEnt};
        failShadowFrame.particles = {makeParticleSample("billboard-p", false),
                                     makeParticleSample("mesh-p", true)};
        {
          QRhiCommandBuffer *cb = nullptr;
          QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
          bool threw = false;
          try {
            (void)scene.renderTyped(rhi, cb, target.get(), doc, failShadowFrame, models, images,
                                    fonts);
          } catch (const Error &e) {
            threw = (e.code == "resource_limit");
          }
          QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
          QVERIFY(threw);
          QCOMPARE(countAvailableBatches(), initialPoolCapacity);
        }

        // Verify receiver box, decal mesh, decal texture, and particle mesh were
        // all rolled back without disturbing already-committed default textures.
        QRhiReadbackResult afterFailEmptyRb;
        const RenderReport emptyAfterFail =
            renderAndRead(scene, makeBaseFrame(22), afterFailEmptyRb);
        QCOMPARE(emptyAfterFail.sceneMeshCount.value_or(99), std::size_t(0));
        QCOMPARE(emptyAfterFail.meshBytes.value_or(99), std::size_t(0));
        QCOMPARE(emptyAfterFail.sceneImageTextureCount.value_or(99), std::size_t(2));

        // Now fail with ONLY a billboard particle at tick=30 (staging Effects3D's
        // cache for tick=30), then immediately render the EXACT SAME tick=30
        // billboard particle frame validly (shadows disabled) and verify pixels
        // match a clean Scene3D (proving Effects3D cache was invalidated).
        auto failParticleFrame = makeBaseFrame(30);
        failParticleFrame.environment->shadows.enabled = true;
        failParticleFrame.entities = {sun1, sun2};
        failParticleFrame.particles = {makeParticleSample("billboard-p", false)};
        {
          QRhiCommandBuffer *cb = nullptr;
          QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
          bool threw = false;
          try {
            (void)scene.renderTyped(rhi, cb, target.get(), doc, failParticleFrame, models, images,
                                    fonts);
          } catch (const Error &e) {
            threw = (e.code == "resource_limit");
          }
          QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
          QVERIFY(threw);
        }

        auto validParticleFrame = makeBaseFrame(30);
        validParticleFrame.particles = {makeParticleSample("billboard-p", false)};
        QRhiReadbackResult particleRb;
        const RenderReport particleRep = renderAndRead(scene, validParticleFrame, particleRb);
        QCOMPARE(particleRep.particleBatches, std::size_t(1));
        if (checkPixels) {
          Scene3D cleanScene;
          QRhiReadbackResult cleanParticleRb;
          (void)renderAndRead(cleanScene, validParticleFrame, cleanParticleRb);
          QCOMPARE(particleRb.data, cleanParticleRb.data);
          const auto center = sampleRgba(particleRb, kW / 2, kH / 2);
          QVERIFY2(center[1] > center[0] + 40 && center[1] > 100,
                   "Recovered Effects3D particle buffers must render green billboard particle");
        }
      }

      // (D) pickEntity and requestPickInFrame roll back staged caches and
      // release batches on preparation errors.
      {
        schema::NativeFrameEntity3D boxEnt;
        boxEnt.id = "pick-box";
        schema::NativeGameVisualPrimitive boxVis;
        boxVis.kind = "primitive";
        boxVis.shape = schema::NativeGameVisualPrimitiveShape::Box;
        boxVis.size = {2.0, 2.0, 2.0};
        boxEnt.visual = boxVis;

        schema::NativeFrameEntity3D missingEnt;
        missingEnt.id = "missing-ent";
        schema::NativeFrameEntity3DVisualModel missingVis;
        missingVis.kind = "model";
        missingVis.assetId = "does-not-exist";
        missingEnt.visual = missingVis;

        auto badPickFrame = makeBaseFrame(40);
        badPickFrame.entities = {boxEnt, missingEnt};

        Scene3D pickScene;
        const std::size_t initialPoolCapacity = countAvailableBatches();
        QVERIFY(initialPoolCapacity > 0);
        bool pickThrew = false;
        try {
          (void)pickScene.pickEntity(rhi, viewportSize, doc, badPickFrame, models, images, kW / 2,
                                     kH / 2);
        } catch (const Error &e) {
          pickThrew = (e.code == "asset");
        }
        QVERIFY(pickThrew);
        QCOMPARE(countAvailableBatches(), initialPoolCapacity);

        QRhiReadbackResult emptyRb;
        const RenderReport emptyAfterPick = renderAndRead(pickScene, makeBaseFrame(41), emptyRb);
        QCOMPARE(emptyAfterPick.sceneMeshCount.value_or(99), std::size_t(0));
        QCOMPARE(emptyAfterPick.meshBytes.value_or(99), std::size_t(0));

        Scene3D inFramePickScene;
        QRhiCommandBuffer *cb = nullptr;
        QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
        bool inFrameThrew = false;
        try {
          inFramePickScene.requestPickInFrame(
              rhi, cb, viewportSize, doc, badPickFrame, models, images, kW / 2, kH / 2,
              [](std::optional<std::string>) {});
        } catch (const Error &e) {
          inFrameThrew = (e.code == "asset");
        }
        QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
        QVERIFY(inFrameThrew);
        QCOMPARE(countAvailableBatches(), initialPoolCapacity);

        const RenderReport emptyAfterInFrame =
            renderAndRead(inFramePickScene, makeBaseFrame(42), emptyRb);
        QCOMPARE(emptyAfterInFrame.sceneMeshCount.value_or(99), std::size_t(0));
        QCOMPARE(emptyAfterInFrame.meshBytes.value_or(99), std::size_t(0));

        if (checkPixels) {
          auto okPickFrame = makeBaseFrame(43);
          okPickFrame.entities = {boxEnt};
          const auto picked = pickScene.pickEntity(rhi, viewportSize, doc, okPickFrame, models,
                                                   images, kW / 2, kH / 2);
          QCOMPARE(picked, std::optional<std::string>("pick-box"));
        }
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

    const int testedBackends =
        runOnGpuBackends(QRhi::Flags{}, [&](QRhi *rhi) { runCheck(rhi, true); });
    if (QTest::currentTestFailed()) {
      return;
    }
    if (testedBackends == 0) {
      QSKIP("No real GPU QRhi backend available in this offscreen environment");
    }
  }

  void scene3dOptimizationsMixedInstancingEmptyHudAndDfgDigest() {
    // 1. R1-29: Embedded DFG LUT binary matches its provenance JSON sha256.
    {
      QFile lut(":/game/native-dfg.rg16f");
      QVERIFY(lut.open(QIODevice::ReadOnly));
      QCOMPARE(lut.size(), qint64(1024));
      const QByteArray rg = lut.readAll();
      QFile prov(":/game/native-dfg.json");
      QVERIFY(prov.open(QIODevice::ReadOnly));
      const auto provDoc = QJsonDocument::fromJson(prov.readAll());
      const std::string expectedSha =
          provDoc.object().value(QStringLiteral("sha256")).toString().toStdString();
      const std::vector<std::uint8_t> lutBytes(rg.begin(), rg.end());
      QVERIFY(!expectedSha.empty());
      QCOMPARE(assetDigest(lutBytes), expectedSha);
    }

    // 2. R1-26 + R1-2: Mixed castShadow identical boxes collapse into ONE forward
    // instanced batch while shadow triangles cover only the 2 casters; empty HUD
    // omits the fullscreen HUD draw vs visible HUD.
    QRhiNullInitParams nullParams;
    std::unique_ptr<QRhi> rhi(QRhi::create(QRhi::Null, &nullParams));
    QVERIFY(bool(rhi));

    constexpr int kW = 160;
    constexpr int kH = 120;
    std::unique_ptr<QRhiTexture> color(
        rhi->newTexture(QRhiTexture::RGBA8, {kW, kH}, 1, QRhiTexture::RenderTarget));
    QVERIFY(color->create());
    QRhiTextureRenderTargetDescription rtDesc;
    rtDesc.setColorAttachments({QRhiColorAttachment(color.get())});
    std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
    std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
    target->setRenderPassDescriptor(pass.get());
    QVERIFY(target->create());

    schema::NativeGame3dDocument doc;
    doc.schemaVersion = 5;
    doc.engine = "native-cpp-1";
    doc.dimension = "3d";
    doc.id = "opt-mixed-inst-hud";
    doc.title = "Opt Test";
    doc.initialSceneId = "main";
    schema::NativeGameFixedCamera cam;
    cam.position = {0.0, 2.0, 8.0};
    cam.target = {0.0, 0.0, 0.0};
    cam.fov = 60.0;
    doc.camera = cam;

    schema::NativeFrame3D frame;
    frame.sceneId = "main";
    frame.tick = 1;
    frame.generation = 1;
    frame.camera = cam;
    schema::NativeGameEnvironment3D env;
    env.background = "#181818";
    env.ambient.color = "#ffffff";
    env.ambient.intensity = 0.5;
    env.sky = schema::NativeGameEnvironment3DSkyColor{.kind = "color"};
    env.shadows.enabled = true;
    schema::NativeGameEnvironment3DShadowsCascades cascades;
    cascades.count = 2;
    cascades.split = 0.5;
    cascades.maxDistance = 30.0;
    env.shadows.cascades = cascades;
    env.shadows.mapSize = int64_t(512);
    env.postProcessing.enabled = true;
    env.postProcessing.toneMapping = "agx";
    env.postProcessing.antialias = "smaa";
    frame.environment = env;

    schema::NativeFrameEntity3D sun;
    sun.id = "sun";
    schema::NativeGameLight3DDirectional dirLight;
    dirLight.kind = "directional";
    dirLight.color = "#ffffff";
    dirLight.intensity = 1.0;
    dirLight.castShadow = true;
    sun.light3d = dirLight;
    frame.entities.push_back(sun);

    for (int i = 0; i < 4; ++i) {
      schema::NativeFrameEntity3D box;
      box.id = "box_" + std::to_string(i);
      box.transform.position = {double(i - 1.5) * 1.5, 0.0, 0.0};
      schema::NativeGameVisualPrimitive prim;
      prim.kind = "primitive";
      prim.shape = schema::NativeGameVisualPrimitiveShape::Box;
      prim.size = {1.0, 1.0, 1.0};
      prim.color = {0.8, 0.3, 0.2, 1.0};
      prim.castShadow = (i < 2);
      prim.receiveShadow = true;
      box.visual = prim;
      frame.entities.push_back(box);
    }

    auto models = std::make_shared<SceneModels3D>();
    auto images = std::make_shared<RenderImages>();
    auto fonts = std::make_shared<RenderFonts>();

    Scene3D scene;
    auto renderOnce = [&](const schema::NativeFrame3D &f, RenderReport &outRep) {
      QRhiCommandBuffer *cb = nullptr;
      QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      outRep = scene.renderTyped(rhi.get(), cb, target.get(), doc, f, models, images, fonts);
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
    };

    RenderReport emptyHudRep;
    renderOnce(frame, emptyHudRep);
    QCOMPARE(emptyHudRep.instancedBatches.value_or(0), std::size_t(1));
    QCOMPARE(emptyHudRep.instancedEntities.value_or(0), std::size_t(4));
    // 2 cascades * 2 casters * 12 triangles/box = 48 shadow triangles (not 96!).
    QCOMPARE(emptyHudRep.shadowTriangles.value_or(0), std::size_t(48));

    // Add a visible HUD panel and verify fullscreenDrawCalls increases by 1.
    schema::NativeFrame3D hudFrame = frame;
    hudFrame.tick = 2;
    schema::NativeGameUiTreeNodesItemPanel panel;
    panel.kind = "panel";
    panel.id = "hud_panel";
    panel.width = 40.0;
    panel.height = 20.0;
    panel.color = "#ffffff";
    panel.opacity = 0.8;
    schema::NativeGameUiFrame uiFrame;
    uiFrame.nodes = std::vector<schema::NativeGameUiTreeNodesItem>{panel};
    hudFrame.ui = uiFrame;
    RenderReport visibleHudRep;
    renderOnce(hudFrame, visibleHudRep);
    QCOMPARE(visibleHudRep.fullscreenDrawCalls.value_or(0),
             emptyHudRep.fullscreenDrawCalls.value_or(0) + 1);
  }

  void scene3dInstancedEntityPickingAndConditionalLinearDepth() {
    initializePbrShaders();
    const int tested = runOnGpuBackends(QRhi::Flags{}, [&](QRhi *rhi) {
      try {
      constexpr int kW = 160;
      constexpr int kH = 120;
      std::unique_ptr<QRhiTexture> colorTex(
          rhi->newTexture(QRhiTexture::RGBA8, {kW, kH}, 1,
                          QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
      QVERIFY(colorTex->create());
      QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
      std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
      std::unique_ptr<QRhiRenderPassDescriptor> pass(target->newCompatibleRenderPassDescriptor());
      target->setRenderPassDescriptor(pass.get());
      QVERIFY(target->create());

      schema::NativeGame3dDocument doc;
      doc.schemaVersion = 5;
      doc.engine = "native-cpp-1";
      doc.dimension = "3d";
      doc.id = "instanced-pick-linear-depth";
      doc.title = "Instanced Pick & Linear Depth";
      doc.initialSceneId = "main";
      schema::NativeGameFixedCamera cam;
      cam.position = {0.0, 0.0, 10.0};
      cam.target = {0.0, 0.0, 0.0};
      cam.fov = 50.0;
      cam.near = 0.1;
      cam.far = 100.0;
      doc.camera = cam;

      schema::NativeGameEnvironment3D env;
      env.background = "#101824";
      env.ambient.color = "#ffffff";
      env.ambient.intensity = 0.8;
      env.shadows.enabled = false;
      env.postProcessing.toneMapping = "agx";
      env.postProcessing.exposure = 1.0;
      env.postProcessing.antialias = "smaa";
      schema::NativeGameScene sc;
      sc.id = "main";
      sc.environment = env;
      doc.scenes.push_back(sc);

      schema::NativeFrame3D frame;
      frame.tick = 1;
      frame.sceneId = "main";
      frame.camera = cam;
      frame.environment = env;

      // 4 identical opaque cubes (instanced into 1 batch) + 1 differently colored unique cube.
      const std::array<double, 4> instX = {-4.5, -1.5, 1.5, 4.5};
      for (std::size_t i = 0; i < instX.size(); ++i) {
        schema::NativeFrameEntity3D ent;
        ent.id = "inst_" + std::to_string(i);
        ent.transform.position = {instX[i], 1.2, 0.0};
        schema::NativeGameVisualPrimitive prim;
        prim.kind = "primitive";
        prim.shape = schema::NativeGameVisualPrimitiveShape::Box;
        prim.size = {1.2, 1.2, 1.2};
        prim.color = {0.75, 0.35, 0.25, 1.0};
        prim.castShadow = false;
        prim.receiveShadow = false;
        ent.visual = prim;
        frame.entities.push_back(std::move(ent));
      }
      {
        schema::NativeFrameEntity3D uniqueEnt;
        uniqueEnt.id = "unique_cube";
        uniqueEnt.transform.position = {0.0, -1.6, 0.0};
        schema::NativeGameVisualPrimitive prim;
        prim.kind = "primitive";
        prim.shape = schema::NativeGameVisualPrimitiveShape::Box;
        prim.size = {1.4, 1.4, 1.4};
        prim.color = {0.2, 0.75, 0.45, 1.0};
        prim.castShadow = false;
        prim.receiveShadow = false;
        uniqueEnt.visual = prim;
        frame.entities.push_back(std::move(uniqueEnt));
      }

      auto models = std::make_shared<SceneModels3D>();
      auto images = std::make_shared<RenderImages>();
      auto fonts = std::make_shared<RenderFonts>();

      const auto projectCenter = [&](const QVector3D &worldPos) -> QPoint {
        QMatrix4x4 view;
        QMatrix4x4 proj;
        view.lookAt({0.0F, 0.0F, 10.0F}, {0.0F, 0.0F, 0.0F}, {0.0F, 1.0F, 0.0F});
        proj.perspective(50.0F, float(kW) / float(kH), 0.1F, 100.0F);
        const QVector4D clip = proj * view * QVector4D(worldPos, 1.0F);
        const float ndcX = clip.x() / clip.w();
        const float ndcY = clip.y() / clip.w();
        return QPoint(int((ndcX * 0.5F + 0.5F) * float(kW)),
                      int((0.5F - ndcY * 0.5F) * float(kH)));
      };

      Scene3D scene;
      scene.setEntityPickingEnabled(true);

      auto renderAndRead = [&](const schema::NativeFrame3D &f, RenderReport &outRep,
                               QRhiReadbackResult &rb) {
        QRhiCommandBuffer *cb = nullptr;
        QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
        outRep = scene.renderTyped(rhi, cb, target.get(), doc, f, models, images, fonts);
        ResourceUpdateBatchGuard readBatch(rhi->nextResourceUpdateBatch());
        readBatch->readBackTexture(QRhiReadbackDescription(colorTex.get()), &rb);
        cb->resourceUpdate(readBatch.take());
        QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
        rhi->finish();
      };

      // 1) R1-27 / R2-23: Instanced entity-ID prepass collapses the 4 instanced
      // cubes into 1 prepass draw call and preserves exact per-instance pick IDs.
      RenderReport pickRep;
      QRhiReadbackResult pickColorRb;
      renderAndRead(frame, pickRep, pickColorRb);
      QCOMPARE(pickRep.instancedBatches.value_or(0), std::size_t(1));
      QCOMPARE(pickRep.instancedEntities.value_or(0), std::size_t(4));
      QCOMPARE(pickRep.sceneDrawCalls.value_or(0), std::size_t(2));
      // totalDrawCalls = scene(2) + shadow(0) + prepass(2: 1 instanced + 1 unique) + fullscreen.
      QCOMPARE(pickRep.totalDrawCalls.value_or(0),
               pickRep.sceneDrawCalls.value_or(0) + pickRep.shadowDrawCalls.value_or(0) +
                   std::size_t(2) + pickRep.fullscreenDrawCalls.value_or(0));
      QVERIFY(!scene.hasForwardLinearDepth());

      for (std::size_t i = 0; i < instX.size(); ++i) {
        const QPoint px = projectCenter({float(instX[i]), 1.2F, 0.0F});
        const auto picked = scene.pickEntityId(px.x(), px.y());
        QVERIFY2(picked.has_value(),
                 qPrintable(QString("Missing pick for inst_%1 at (%2,%3)")
                                .arg(i)
                                .arg(px.x())
                                .arg(px.y())));
        QCOMPARE(*picked, "inst_" + std::to_string(i));
      }
      {
        const QPoint uniquePx = projectCenter({0.0F, -1.6F, 0.0F});
        const auto pickedUnique = scene.pickEntityId(uniquePx.x(), uniquePx.y());
        QVERIFY(pickedUnique.has_value());
        QCOMPARE(*pickedUnique, std::string("unique_cube"));
        QVERIFY(!scene.pickEntityId(2, 2).has_value());
      }
      // Verify on-demand offscreen pickEntity() also picks instanced meshes accurately.
      {
        const QPoint p0 = projectCenter({float(instX[0]), 1.2F, 0.0F});
        const QPoint p2 = projectCenter({float(instX[2]), 1.2F, 0.0F});
        const auto off0 = scene.pickEntity(rhi, {kW, kH}, doc, frame, models, images, p0.x(), p0.y());
        const auto off2 = scene.pickEntity(rhi, {kW, kH}, doc, frame, models, images, p2.x(), p2.y());
        QVERIFY(off0.has_value());
        QCOMPARE(*off0, std::string("inst_0"));
        QVERIFY(off2.has_value());
        QCOMPARE(*off2, std::string("inst_2"));
      }
      // Verify in-frame async 1x1 pick on instanced meshes.
      {
        std::optional<std::string> asyncPick1;
        std::optional<std::string> asyncPick3;
        const QPoint p1 = projectCenter({float(instX[1]), 1.2F, 0.0F});
        const QPoint p3 = projectCenter({float(instX[3]), 1.2F, 0.0F});
        QRhiCommandBuffer *cb = nullptr;
        QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
        (void)scene.renderTyped(rhi, cb, target.get(), doc, frame, models, images, fonts);
        scene.requestPickInFrame(rhi, cb, {kW, kH}, doc, frame, models, images, p1.x(), p1.y(),
                                 [&](std::optional<std::string> id) { asyncPick1 = std::move(id); });
        scene.requestPickInFrame(rhi, cb, {kW, kH}, doc, frame, models, images, p3.x(), p3.y(),
                                 [&](std::optional<std::string> id) { asyncPick3 = std::move(id); });
        QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
        rhi->finish();
        QVERIFY(asyncPick1.has_value());
        QCOMPARE(*asyncPick1, std::string("inst_1"));
        QVERIFY(asyncPick3.has_value());
        QCOMPARE(*asyncPick3, std::string("inst_3"));
      }

      // 2) R2-6: Conditional forward linear depth & single-pass forward with
      // transparent PBR + hard particles vs soft particles.
      scene.setEntityPickingEnabled(false);
      schema::NativeFrame3D hardFrame = frame;
      hardFrame.tick = 2;
      {
        schema::NativeFrameEntity3D glass;
        glass.id = "glass";
        glass.transform.position = {0.0, 0.0, 2.0};
        schema::NativeGameVisualPrimitive prim;
        prim.kind = "primitive";
        prim.shape = schema::NativeGameVisualPrimitiveShape::Box;
        prim.size = {2.0, 1.2, 0.2};
        schema::NativeGameMaterial3D mat;
        mat.color = "#40c0ff";
        mat.opacity = 0.45;
        mat.alphaMode = schema::NativeGameMaterial3DAlphaMode::Blend;
        prim.material = mat;
        prim.castShadow = false;
        prim.receiveShadow = false;
        glass.visual = prim;
        hardFrame.entities.push_back(std::move(glass));
      }
      {
        schema::NativeGameParticleSample hardP;
        hardP.entityId = "fx";
        hardP.emitterId = "smoke";
        hardP.position = {0.0, 0.0, 1.0};
        hardP.size = 2.0;
        hardP.opacity = 0.7;
        hardP.color = {1.0, 0.85, 0.3};
        hardP.softness = 0.0;
        hardP.render = schema::NativeGameParticleRenderBillboard{};
        hardFrame.particles.push_back(hardP);
      }

      RenderReport hardRep1;
      QRhiReadbackResult hardRb1;
      renderAndRead(hardFrame, hardRep1, hardRb1);
      QVERIFY(!scene.hasForwardLinearDepth());
      QVERIFY(!hardRb1.data.isEmpty());

      // Toggle soft particle on at the same resolution -> allocates linear depth.
      schema::NativeFrame3D softFrame = hardFrame;
      softFrame.tick = 3;
      softFrame.particles[0].softness = 2.0;
      RenderReport softRep;
      QRhiReadbackResult softRb;
      renderAndRead(softFrame, softRep, softRb);
      QVERIFY(scene.hasForwardLinearDepth());
      QVERIFY(!softRb.data.isEmpty());

      // Toggle back to hard particle -> drops linear depth and reproduces
      // single-pass pixels bit-for-bit.
      schema::NativeFrame3D hardFrame2 = hardFrame;
      hardFrame2.tick = 4;
      RenderReport hardRep2;
      QRhiReadbackResult hardRb2;
      renderAndRead(hardFrame2, hardRep2, hardRb2);
      QVERIFY(!scene.hasForwardLinearDepth());
      QCOMPARE(hardRb2.data, hardRb1.data);
      } catch (const Error &e) {
        QFAIL(qPrintable(QString("Error(%1): %2")
                             .arg(QString::fromStdString(e.code),
                                  QString::fromUtf8(e.what()))));
      }
    });
    QVERIFY2(tested > 0, "Expected Metal/GPU backend for instanced picking & linear depth test");
  }
};
int main(int argc, char **argv) {
  QGuiApplication app(argc, argv);
  RenderTest test;
  return QTest::qExec(&test, argc, argv);
}
#include "RenderTest.moc"
