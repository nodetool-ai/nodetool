#include "render/PostFX3D.h"
#include "render/Scene2D.h"
#include "boundary/RuntimeJsonCodec.h"
#include "core/Error.h"
#include "document/Schema.h"
#include <QDir>
#include <QFile>
#include <QGuiApplication>
#include <QImage>
#include <QOffscreenSurface>
#include <QSurfaceFormat>
#if QT_CONFIG(vulkan)
#include <QVulkanInstance>
#endif
#include <QtTest>
#include <qfloat16.h>
#include <rhi/qrhi.h>
#include <rhi/qrhi_platform.h>
#include <array>
#include <bit>
#include <iostream>
#include <memory>
#include <string>
#include <vector>
static void initializeShaders() { Q_INIT_RESOURCE(game_pbr_shaders); }
using namespace nodetool::game;
namespace {
struct TestRhi {
#if QT_CONFIG(vulkan)
  std::unique_ptr<QVulkanInstance> vulkanInstance;
#endif
  std::unique_ptr<QOffscreenSurface> surface;
  std::unique_ptr<QRhi> rhi;
  std::string backendName;
};
TestRhi createTestRhi() {
  TestRhi out;
  const QByteArray requested = qgetenv("QSG_RHI_BACKEND").trimmed().toLower();
  const bool debugLayer =
      qEnvironmentVariableIntValue("QT_RHI_DEBUG_LAYER") != 0 ||
      qEnvironmentVariableIntValue("QSG_RHI_DEBUG_LAYER") != 0;

  const auto tryMetal = [&]() -> bool {
#ifdef Q_OS_MACOS
    QRhiMetalInitParams params;
    out.rhi.reset(QRhi::create(QRhi::Metal, &params));
    if (out.rhi) {
      out.backendName = "Metal";
      return true;
    }
#endif
    return false;
  };

  const auto tryVulkan = [&]() -> bool {
#if QT_CONFIG(vulkan)
    auto instance = std::make_unique<QVulkanInstance>();
    instance->setApiVersion(QVersionNumber(1, 1));
    instance->setExtensions(QRhiVulkanInitParams::preferredInstanceExtensions());
    if (debugLayer) {
      instance->setLayers({QByteArrayLiteral("VK_LAYER_KHRONOS_validation")});
    }
    if (!instance->create()) {
      return false;
    }
    QRhiVulkanInitParams params;
    params.inst = instance.get();
    out.rhi.reset(QRhi::create(QRhi::Vulkan, &params));
    if (out.rhi) {
      out.vulkanInstance = std::move(instance);
      out.backendName = "Vulkan";
      return true;
    }
#endif
    (void)debugLayer;
    return false;
  };

  const auto tryOpenGl = [&]() -> bool {
    QRhiGles2InitParams init;
#ifdef Q_OS_MACOS
    if (QGuiApplication::platformName() == QLatin1String("offscreen")) {
      return false;
    }
    QSurfaceFormat format;
    format.setVersion(3, 3);
    format.setProfile(QSurfaceFormat::CoreProfile);
    init.format = format;
    out.surface.reset(QRhiGles2InitParams::newFallbackSurface(format));
#else
    out.surface.reset(QRhiGles2InitParams::newFallbackSurface());
#endif
    init.fallbackSurface = out.surface.get();
    out.rhi.reset(QRhi::create(QRhi::OpenGLES2, &init));
    if (out.rhi) {
      out.backendName = "OpenGLES2";
      return true;
    }
    out.surface.reset();
    return false;
  };

  bool ok = false;
  if (requested == "vulkan") {
    ok = tryVulkan();
  } else if (requested == "metal") {
    ok = tryMetal();
  } else if (requested == "opengl" || requested == "gl" || requested == "gles2") {
    ok = tryOpenGl();
  } else {
#ifdef Q_OS_MACOS
    ok = tryMetal() || tryOpenGl();
#else
    ok = tryOpenGl() || tryVulkan();
#endif
  }

  if (ok && out.rhi) {
    std::cout << "[rhi] backend=" << out.backendName << '\n' << std::flush;
  }
  return out;
}
template <typename Fn>
void verifyErrorCode(Fn &&fn, const std::string &expectedCode) {
  bool caught = false;
  try {
    fn();
  } catch (const Error &err) {
    caught = true;
    QCOMPARE(err.code, expectedCode);
  }
  QVERIFY2(caught, ("Expected Error with code: " + expectedCode).c_str());
}
Json postfxReportToJsonFull(const PostFX3D &post) {
  Json out = boundary::postfxReportToJson(post.reportTyped());
  out["passes"] = post.completedPasses();
  out["targetBytes"] = post.targetBytes();
  out["maxTargetBytes"] = PostFX3D::MaxTargetBytes;
  out["smaa"] = "1x-medium";
  out["bloomMips"] = PostFX3D::BloomMips;
  return out;
}
} // namespace
class PostFXTest final : public QObject {
  Q_OBJECT
private slots:
  void featurePixels() {
    initializeShaders();
    auto testRhi = createTestRhi();
    auto &rhi = testRhi.rhi;
    QVERIFY2(rhi != nullptr, "PostFX pixel tests require a real GPU QRhi");
    PostFX3D post;
    constexpr int width = 128, height = 96;
    std::vector<qfloat16> logical(width * height * 4);
    Json bits = Json::array();
    for (int y = 0; y < height; ++y) { for (int x = 0; x < width; ++x) {
      const bool edge = x > y * 4 / 3, hotspot = x >= 60 && x < 68 && y >= 44 && y < 52;
      const std::array<float, 4> color{hotspot ? 12.f : edge ? 2.f : .02f, float(y) / height * .8f, float(x) / width * .4f, 1.f};
      for (int c = 0; c < 4; ++c) { const qfloat16 value(color[c]); logical[(y * width + x) * 4 + c] = value; bits.push_back(std::bit_cast<quint16>(value)); }
    } }
    auto physical = logical;
    if (rhi->isYUpInFramebuffer()) { for (int y = 0; y < height; ++y) { std::copy_n(logical.data() + y * width * 4, width * 4, physical.data() + (height - 1 - y) * width * 4); } }
    std::unique_ptr<QRhiTexture> input(rhi->newTexture(QRhiTexture::RGBA16F, {width, height})); QVERIFY(input->create());
    const QString directory = qEnvironmentVariable("NODETOOL_POSTFX_REPORT_DIR", QDir::tempPath() + "/native-postfx-tests"); QVERIFY(QDir().mkpath(directory));
    Json fixtures = {{"width", width}, {"height", height}, {"rgba16", bits}, {"cases", Json::array()}};
    const Json base = {{"enabled", true}, {"toneMapping", "agx"}, {"antialias", "smaa"}, {"exposure", 1.15}};
    Json bloom = base; bloom["bloom"] = {{"intensity", .65}, {"radius", .3}, {"threshold", .45}, {"softness", .1}};
    Json vignette = base; vignette["vignette"] = {{"intensity", .6}, {"radius", .3}, {"softness", .5}};
    Json combined = bloom; combined["vignette"] = vignette["vignette"];
    std::array<std::pair<const char *, Json>, 5> cases{{{"agx", base}, {"bloom", bloom}, {"vignette", vignette}, {"combined", combined}, {"softness", combined}}};
    cases[4].second["bloom"]["softness"] = .45;
    QImage combinedImage;
    for (const auto &[name, settings] : cases) {
      QRhiCommandBuffer *cb = nullptr; QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
      auto *upload = rhi->nextResourceUpdateBatch();
      upload->uploadTexture(input.get(), QRhiTextureUploadDescription({QRhiTextureUploadEntry(0, 0, QRhiTextureSubresourceUploadDescription(QByteArray(reinterpret_cast<const char *>(physical.data()), qsizetype(physical.size() * sizeof(qfloat16)))))}));
      cb->resourceUpdate(upload);
      const auto env = schema::fromJson_NativeGameEnvironment3D({{"postProcessing", settings}});
      auto *output = post.renderTyped(rhi.get(), cb, input.get(), {width, height}, env);
      QRhiReadbackResult result;
      auto *read = rhi->nextResourceUpdateBatch(); read->readBackTexture(QRhiReadbackDescription(output), &result); cb->resourceUpdate(read);
      QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
      rhi->finish(); QCOMPARE(result.pixelSize, QSize(width, height));
      QImage image(reinterpret_cast<const uchar *>(result.data.constData()), width, height, QImage::Format_RGBA8888); image = image.copy();
      if (rhi->isYUpInFramebuffer()) { image = image.flipped(Qt::Vertical); }
      QVERIFY(image.save(directory + "/" + QString::fromLatin1(name) + "-native.png"));
      if (std::string(name) == "combined") { combinedImage = image; }
      if (std::string(name) == "softness") { QVERIFY(image != combinedImage); }
      // 5 downsample + 4 tent upsample + 1 final color (bloom add, AgX, vignette) + 3 SMAA = 13.
      const auto report = postfxReportToJsonFull(post); QCOMPARE(post.completedPasses(), settings.contains("bloom") ? 13 : 4);
      fixtures["cases"].push_back({{"name", name}, {"postProcessing", settings}, {"nativeReport", report}});
    }
    QFile file(directory + "/fixtures.json"); QVERIFY(file.open(QIODevice::WriteOnly)); file.write(QByteArray::fromStdString(fixtures.dump()));
    QRhiCommandBuffer *cb = nullptr;
    QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
    std::unique_ptr<QRhiTexture> oversized(rhi->newTexture(QRhiTexture::RGBA16F, {8192, 8192}));
    const auto baseEnv = schema::fromJson_NativeGameEnvironment3D({{"postProcessing", base}});
    QVERIFY_THROWS_EXCEPTION(std::exception, post.renderTyped(rhi.get(), cb, oversized.get(), {8192, 8192}, baseEnv));
    Json invalid = base; invalid["toneMapping"] = "aces";
    const auto invalidEnv = schema::fromJson_NativeGameEnvironment3D({{"postProcessing", invalid}});
    QVERIFY_THROWS_EXCEPTION(std::exception, post.renderTyped(rhi.get(), cb, input.get(), {width, height}, invalidEnv));
    QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);
    post.reset();
  }

  void typedRenderAndReport() {
    initializeShaders();
    auto testRhi = createTestRhi();
    auto &rhi = testRhi.rhi;
    QVERIFY2(rhi != nullptr, "PostFX typed tests require a real GPU QRhi");

    PostFX3D post;
    const PostFXReport3D initialReport = post.reportTyped();
    QCOMPARE(initialReport.toneMapping, std::string("none"));
    QCOMPARE(initialReport.antialias, std::string("none"));
    QCOMPARE(initialReport.bloom, false);
    QCOMPARE(initialReport.vignette, false);
    QCOMPARE(initialReport.active, false);

    constexpr int width = 128, height = 96;
    std::vector<qfloat16> logical(width * height * 4);
    for (int y = 0; y < height; ++y) {
      for (int x = 0; x < width; ++x) {
        const bool edge = x > y * 4 / 3;
        const bool hotspot = x >= 60 && x < 68 && y >= 44 && y < 52;
        const std::array<float, 4> color{hotspot ? 12.f : edge ? 2.f : .02f,
                                         float(y) / height * .8f,
                                         float(x) / width * .4f, 1.f};
        for (int c = 0; c < 4; ++c) {
          logical[(y * width + x) * 4 + c] = qfloat16(color[c]);
        }
      }
    }
    auto physical = logical;
    if (rhi->isYUpInFramebuffer()) {
      for (int y = 0; y < height; ++y) {
        std::copy_n(logical.data() + y * width * 4, width * 4,
                    physical.data() + (height - 1 - y) * width * 4);
      }
    }
    std::unique_ptr<QRhiTexture> input(rhi->newTexture(QRhiTexture::RGBA16F, {width, height}));
    QVERIFY(input->create());

    auto makeBaseEnv = []() {
      schema::NativeGameEnvironment3D env;
      env.postProcessing.enabled = true;
      env.postProcessing.toneMapping = "agx";
      env.postProcessing.antialias = "smaa";
      env.postProcessing.exposure = 1.15;
      return env;
    };
    const schema::NativeGameEnvironment3DPostProcessingBloom bloomCfg{
        .threshold = 0.45, .softness = 0.1, .radius = 0.3, .intensity = 0.65};
    const schema::NativeGameEnvironment3DPostProcessingVignette vignetteCfg{
        .intensity = 0.6, .radius = 0.3, .softness = 0.5};

    schema::NativeGameEnvironment3D agxEnv = makeBaseEnv();
    schema::NativeGameEnvironment3D bloomEnv = makeBaseEnv();
    bloomEnv.postProcessing.bloom = bloomCfg;
    schema::NativeGameEnvironment3D vignetteEnv = makeBaseEnv();
    vignetteEnv.postProcessing.vignette = vignetteCfg;
    schema::NativeGameEnvironment3D combinedEnv = bloomEnv;
    combinedEnv.postProcessing.vignette = vignetteCfg;
    schema::NativeGameEnvironment3D softnessEnv = combinedEnv;
    softnessEnv.postProcessing.bloom->softness = 0.45;

    const Json baseJson = {{"enabled", true}, {"toneMapping", "agx"}, {"antialias", "smaa"}, {"exposure", 1.15}};
    Json bloomJson = baseJson;
    bloomJson["bloom"] = {{"intensity", .65}, {"radius", .3}, {"threshold", .45}, {"softness", .1}};
    Json vignetteJson = baseJson;
    vignetteJson["vignette"] = {{"intensity", .6}, {"radius", .3}, {"softness", .5}};
    Json combinedJson = bloomJson;
    combinedJson["vignette"] = vignetteJson["vignette"];
    Json softnessJson = combinedJson;
    softnessJson["bloom"]["softness"] = .45;

    struct TypedCase {
      const char *name;
      schema::NativeGameEnvironment3D typedEnv;
      Json legacyEnv;
      int expectedPasses;
      bool expectedBloom;
      bool expectedVignette;
    };
    const std::array<TypedCase, 5> cases{{
        {"agx", agxEnv, {{"postProcessing", baseJson}}, 4, false, false},
        {"bloom", bloomEnv, {{"postProcessing", bloomJson}}, 13, true, false},
        {"vignette", vignetteEnv, {{"postProcessing", vignetteJson}}, 4, false, true},
        {"combined", combinedEnv, {{"postProcessing", combinedJson}}, 13, true, true},
        {"softness", softnessEnv, {{"postProcessing", softnessJson}}, 13, true, true},
    }};

    auto runFrame = [&](auto &&renderFn) -> QImage {
      QRhiCommandBuffer *cb = nullptr;
      const auto beginStatus = rhi->beginOffscreenFrame(&cb);
      if (beginStatus != QRhi::FrameOpSuccess) { return {}; }
      auto *upload = rhi->nextResourceUpdateBatch();
      upload->uploadTexture(
          input.get(),
          QRhiTextureUploadDescription({QRhiTextureUploadEntry(
              0, 0,
              QRhiTextureSubresourceUploadDescription(QByteArray(
                  reinterpret_cast<const char *>(physical.data()),
                  qsizetype(physical.size() * sizeof(qfloat16)))))}));
      cb->resourceUpdate(upload);
      auto *output = renderFn(cb);
      QRhiReadbackResult result;
      auto *read = rhi->nextResourceUpdateBatch();
      read->readBackTexture(QRhiReadbackDescription(output), &result);
      cb->resourceUpdate(read);
      if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) { return {}; }
      rhi->finish();
      QImage image(reinterpret_cast<const uchar *>(result.data.constData()),
                   width, height, QImage::Format_RGBA8888);
      image = image.copy();
      if (rhi->isYUpInFramebuffer()) { image = image.flipped(Qt::Vertical); }
      return image;
    };

    QImage combinedImage;
    for (const auto &entry : cases) {
      const QImage typedImage = runFrame([&](QRhiCommandBuffer *cb) {
        return post.renderTyped(rhi.get(), cb, input.get(), {width, height},
                                entry.typedEnv);
      });
      QVERIFY2(!typedImage.isNull(), entry.name);

      const PostFXReport3D typedReport = post.reportTyped();
      QCOMPARE(typedReport.toneMapping, std::string("agx"));
      QCOMPARE(typedReport.antialias, std::string("smaa"));
      QCOMPARE(typedReport.bloom, entry.expectedBloom);
      QCOMPARE(typedReport.vignette, entry.expectedVignette);
      QCOMPARE(typedReport.active, true);

      const Json reportJson = postfxReportToJsonFull(post);
      QCOMPARE(post.completedPasses(), entry.expectedPasses);
      QVERIFY(post.targetBytes() > 0);
      // Cases toggle effects at one size: the allocation follows the plan.
      QCOMPARE(std::uint64_t(post.targetBytes()),
               PostFX3D::requiredTargetBytes({width, height}, entry.typedEnv, rhi.get()));
      QCOMPARE(PostFX3D::MaxTargetBytes, 512ULL * 1024 * 1024);
      QCOMPARE(reportJson.at("smaa").get<std::string>(), std::string("1x-medium"));
      QCOMPARE(PostFX3D::BloomMips, 5);
      QCOMPARE(boundary::postfxReportFromJson(reportJson), typedReport);

      const QImage decodedImage = runFrame([&](QRhiCommandBuffer *cb) {
        return post.renderTyped(rhi.get(), cb, input.get(), {width, height},
                                schema::fromJson_NativeGameEnvironment3D(entry.legacyEnv));
      });
      QCOMPARE(typedImage, decodedImage);

      if (std::string(entry.name) == "combined") { combinedImage = typedImage; }
      if (std::string(entry.name) == "softness") { QVERIFY(typedImage != combinedImage); }
    }

    // Typed validation & resource-limit checks.
    QRhiCommandBuffer *cb = nullptr;
    QCOMPARE(rhi->beginOffscreenFrame(&cb), QRhi::FrameOpSuccess);
    {
      schema::NativeGameEnvironment3D missingPost = makeBaseEnv();
      missingPost.omittedFields_.set(3);
      verifyErrorCode([&] { post.renderTyped(rhi.get(), cb, input.get(), {width, height}, missingPost); },
                      "unavailable_capability");

      schema::NativeGameEnvironment3D disabledPost = makeBaseEnv();
      disabledPost.postProcessing.enabled = false;
      verifyErrorCode([&] { post.renderTyped(rhi.get(), cb, input.get(), {width, height}, disabledPost); },
                      "unavailable_capability");

      schema::NativeGameEnvironment3D badTone = makeBaseEnv();
      badTone.postProcessing.toneMapping = "aces";
      verifyErrorCode([&] { post.renderTyped(rhi.get(), cb, input.get(), {width, height}, badTone); },
                      "unavailable_capability");

      schema::NativeGameEnvironment3D badAA = makeBaseEnv();
      badAA.postProcessing.antialias = "none";
      verifyErrorCode([&] { post.renderTyped(rhi.get(), cb, input.get(), {width, height}, badAA); },
                      "unavailable_capability");

      verifyErrorCode([&] { post.renderTyped(rhi.get(), cb, input.get(), {width + 1, height}, agxEnv); },
                      "render");

      std::unique_ptr<QRhiTexture> oversized(rhi->newTexture(QRhiTexture::RGBA16F, {8192, 8192}));
      verifyErrorCode([&] { post.renderTyped(rhi.get(), cb, oversized.get(), {8192, 8192}, agxEnv); },
                      "resource_limit");
    }
    QCOMPARE(rhi->endOffscreenFrame(), QRhi::FrameOpSuccess);

    post.reset();
    const PostFXReport3D resetReport = post.reportTyped();
    QCOMPARE(resetReport, PostFXReport3D{});
    QCOMPARE(post.completedPasses(), 0);
  }

  void targetPlanAdmission() {
    schema::NativeGameEnvironment3D plain;
    plain.postProcessing.enabled = true;
    plain.postProcessing.toneMapping = "agx";
    plain.postProcessing.antialias = "smaa";
    schema::NativeGameEnvironment3D vignette = plain;
    vignette.postProcessing.vignette = schema::NativeGameEnvironment3DPostProcessingVignette{};
    schema::NativeGameEnvironment3D combined = vignette;
    combined.postProcessing.bloom = schema::NativeGameEnvironment3DPostProcessingBloom{};
    constexpr std::uint64_t lookups = 160ULL * 560 * 4 + 66ULL * 33 * 4;
    // 129x97: bloom mips 65x49, 33x25, 17x13, 9x7, 5x4; four upsample targets
    // reuse the first four sizes. Full resolution: RGBA16F final color, SMAA
    // edges (RGBA16F without a QRhi), RGBA16F weights and RGBA8 output.
    constexpr std::uint64_t full = 129ULL * 97;
    constexpr std::uint64_t bloomPixels = 2 * (3185 + 825 + 221 + 63) + 20;
    QCOMPARE(PostFX3D::requiredTargetBytes({129, 97}, plain), lookups + full * 28);
    QCOMPARE(PostFX3D::requiredTargetBytes({129, 97}, vignette), lookups + full * 28);
    schema::NativeGameEnvironment3D zeroBloom = plain;
    zeroBloom.postProcessing.bloom = schema::NativeGameEnvironment3DPostProcessingBloom{.intensity = 0.0};
    QCOMPARE(PostFX3D::requiredTargetBytes({129, 97}, zeroBloom), lookups + full * 28);
    QCOMPARE(PostFX3D::requiredTargetBytes({129, 97}, combined), lookups + full * 28 + bloomPixels * 8);
    // MobileBaseline at 2560x1440 output and 0.85 scale renders 2176x1224
    // without bloom inside its 128 MiB PostFX budget.
    QVERIFY(PostFX3D::requiredTargetBytes({2176, 1224}, vignette) <= 128ULL * 1024 * 1024);
    QVERIFY(PostFX3D::requiredTargetBytes({2176, 1224}, combined) <= 128ULL * 1024 * 1024);
    QVERIFY(PostFX3D::requiredTargetBytes({8192, 8192}, plain) > PostFX3D::MaxTargetBytes);
  }

  void resizeAndToggleKeepPixels() {
    initializeShaders();
    auto testRhi = createTestRhi();
    auto &rhi = testRhi.rhi;
    QVERIFY2(rhi != nullptr, "PostFX resize tests require a real GPU QRhi");
    schema::NativeGameEnvironment3D plain;
    plain.postProcessing.enabled = true;
    plain.postProcessing.toneMapping = "agx";
    plain.postProcessing.antialias = "smaa";
    plain.postProcessing.exposure = 1.15;
    schema::NativeGameEnvironment3D combined = plain;
    combined.postProcessing.bloom = schema::NativeGameEnvironment3DPostProcessingBloom{
        .threshold = 0.45, .softness = 0.1, .radius = 0.3, .intensity = 0.65};
    combined.postProcessing.vignette = schema::NativeGameEnvironment3DPostProcessingVignette{
        .intensity = 0.6, .radius = 0.3, .softness = 0.5};
    PostFX3D post;
    const auto render = [&](QSize size, const schema::NativeGameEnvironment3D &env) -> QImage {
      std::vector<qfloat16> pixels(std::size_t(size.width()) * std::size_t(size.height()) * 4);
      for (int y = 0; y < size.height(); ++y) {
        for (int x = 0; x < size.width(); ++x) {
          const bool edge = x > y * 4 / 3;
          const std::array<float, 4> color{edge ? 6.f : .02f, float(y) / float(size.height()), .2f, 1.f};
          for (int c = 0; c < 4; ++c) { pixels[(std::size_t(y) * std::size_t(size.width()) + std::size_t(x)) * 4 + std::size_t(c)] = qfloat16(color[std::size_t(c)]); }
        }
      }
      std::unique_ptr<QRhiTexture> input(rhi->newTexture(QRhiTexture::RGBA16F, size));
      if (!input->create()) { return {}; }
      QRhiCommandBuffer *cb = nullptr;
      if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess) { return {}; }
      auto *upload = rhi->nextResourceUpdateBatch();
      upload->uploadTexture(input.get(), QRhiTextureUploadDescription({QRhiTextureUploadEntry(0, 0, QRhiTextureSubresourceUploadDescription(QByteArray(reinterpret_cast<const char *>(pixels.data()), qsizetype(pixels.size() * sizeof(qfloat16)))))}));
      cb->resourceUpdate(upload);
      auto *output = post.renderTyped(rhi.get(), cb, input.get(), size, env);
      QRhiReadbackResult result;
      auto *read = rhi->nextResourceUpdateBatch(); read->readBackTexture(QRhiReadbackDescription(output), &result); cb->resourceUpdate(read);
      if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) { return {}; }
      rhi->finish();
      if (post.targetBytes() != PostFX3D::requiredTargetBytes(size, env, rhi.get())) { return {}; }
      QImage image(reinterpret_cast<const uchar *>(result.data.constData()), size.width(), size.height(), QImage::Format_RGBA8888);
      return image.copy();
    };
    const QImage first = render({97, 61}, combined);
    QVERIFY(!first.isNull());
    QCOMPARE(post.completedPasses(), 13);
    const auto combinedBytes = post.targetBytes();
    const QImage plainImage = render({97, 61}, plain);
    QVERIFY(!plainImage.isNull());
    QCOMPARE(post.completedPasses(), 4);
    QVERIFY(post.targetBytes() < combinedBytes);
    QVERIFY(plainImage != first);
    QVERIFY(!render({160, 90}, combined).isNull());
    QCOMPARE(post.completedPasses(), 13);
    // Back at the first size and features, recreated targets reproduce the frame.
    QCOMPARE(render({97, 61}, combined), first);
    QCOMPARE(post.targetBytes(), combinedBytes);
  }

  void sanitizeNanAndInfHdr() {
    initializeShaders();
    auto testRhi = createTestRhi();
    auto &rhi = testRhi.rhi;
    QVERIFY2(rhi != nullptr, "PostFX NaN/Inf tests require a real GPU QRhi");

    PostFX3D post;
    constexpr int width = 128, height = 96;
    std::vector<qfloat16> cleanLogical(std::size_t(width) * height * 4);
    for (int y = 0; y < height; ++y) {
      for (int x = 0; x < width; ++x) {
        const bool hotspot = x >= 8 && x < 16 && y >= 8 && y < 16;
        const std::array<float, 4> color{
            hotspot ? 6.0f : 0.15f, hotspot ? 4.0f : 0.20f,
            hotspot ? 2.0f : 0.25f, 1.0f};
        for (int c = 0; c < 4; ++c) {
          cleanLogical[(std::size_t(y) * width + x) * 4 + c] = qfloat16(color[c]);
        }
      }
    }

    auto zeroedLogical = cleanLogical;
    auto corruptLogical = cleanLogical;
    const auto setHalfPixel = [](std::vector<qfloat16> &buf, int x, int y, quint16 bits) {
      const qfloat16 value = std::bit_cast<qfloat16>(bits);
      for (int c = 0; c < 3; ++c) {
        buf[(std::size_t(y) * width + x) * 4 + c] = value;
      }
      buf[(std::size_t(y) * width + x) * 4 + 3] = qfloat16(1.0f);
    };
    constexpr int nanX = 40, nanY = 32;
    constexpr int posInfX = 88, posInfY = 64;
    constexpr int negInfX = 64, negInfY = 48;
    setHalfPixel(zeroedLogical, nanX, nanY, quint16(0x0000));
    setHalfPixel(zeroedLogical, posInfX, posInfY, quint16(0x0000));
    setHalfPixel(zeroedLogical, negInfX, negInfY, quint16(0x0000));
    setHalfPixel(corruptLogical, nanX, nanY, quint16(0x7e00));       // IEEE-754 binary16 qNaN
    setHalfPixel(corruptLogical, posInfX, posInfY, quint16(0x7c00)); // IEEE-754 binary16 +Inf
    setHalfPixel(corruptLogical, negInfX, negInfY, quint16(0xfc00)); // IEEE-754 binary16 -Inf

    std::unique_ptr<QRhiTexture> input(
        rhi->newTexture(QRhiTexture::RGBA16F, {width, height}));
    QVERIFY(input->create());

    auto renderBuffer = [&](const std::vector<qfloat16> &logical,
                            const schema::NativeGameEnvironment3D &env) -> QImage {
      auto physical = logical;
      if (rhi->isYUpInFramebuffer()) {
        for (int y = 0; y < height; ++y) {
          std::copy_n(logical.data() + std::size_t(y) * width * 4,
                      std::size_t(width) * 4,
                      physical.data() + std::size_t(height - 1 - y) * width * 4);
        }
      }
      QRhiCommandBuffer *cb = nullptr;
      if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess) {
        return {};
      }
      auto *upload = rhi->nextResourceUpdateBatch();
      upload->uploadTexture(
          input.get(),
          QRhiTextureUploadDescription({QRhiTextureUploadEntry(
              0, 0,
              QRhiTextureSubresourceUploadDescription(QByteArray(
                  reinterpret_cast<const char *>(physical.data()),
                  qsizetype(physical.size() * sizeof(qfloat16)))))}));
      cb->resourceUpdate(upload);
      auto *output = post.renderTyped(rhi.get(), cb, input.get(), {width, height}, env);
      QRhiReadbackResult result;
      auto *read = rhi->nextResourceUpdateBatch();
      read->readBackTexture(QRhiReadbackDescription(output), &result);
      cb->resourceUpdate(read);
      if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) {
        return {};
      }
      rhi->finish();
      QImage image(reinterpret_cast<const uchar *>(result.data.constData()),
                   width, height, QImage::Format_RGBA8888);
      image = image.copy();
      if (rhi->isYUpInFramebuffer()) {
        image = image.flipped(Qt::Vertical);
      }
      return image;
    };

    schema::NativeGameEnvironment3D tonemapEnv;
    tonemapEnv.postProcessing.enabled = true;
    tonemapEnv.postProcessing.toneMapping = "agx";
    tonemapEnv.postProcessing.antialias = "smaa";
    tonemapEnv.postProcessing.exposure = 1.0;

    schema::NativeGameEnvironment3D bloomEnv = tonemapEnv;
    bloomEnv.postProcessing.bloom =
        schema::NativeGameEnvironment3DPostProcessingBloom{
            .threshold = 0.45, .softness = 0.1, .radius = 0.3, .intensity = 0.65};

    const QImage cleanBloom = renderBuffer(cleanLogical, bloomEnv);
    const QImage zeroedBloom = renderBuffer(zeroedLogical, bloomEnv);
    const QImage corruptBloom = renderBuffer(corruptLogical, bloomEnv);
    const QImage cleanTone = renderBuffer(cleanLogical, tonemapEnv);
    const QImage zeroedTone = renderBuffer(zeroedLogical, tonemapEnv);
    const QImage corruptTone = renderBuffer(corruptLogical, tonemapEnv);
    QVERIFY(!cleanBloom.isNull());
    QVERIFY(!zeroedBloom.isNull());
    QVERIFY(!corruptBloom.isNull());
    QVERIFY(!cleanTone.isNull());
    QVERIFY(!zeroedTone.isNull());
    QVERIFY(!corruptTone.isNull());

    const auto nearCorrupt = [&](int x, int y, int radius) {
      return (std::abs(x - nanX) <= radius && std::abs(y - nanY) <= radius) ||
             (std::abs(x - posInfX) <= radius && std::abs(y - posInfY) <= radius) ||
             (std::abs(x - negInfX) <= radius && std::abs(y - negInfY) <= radius);
    };

    // Baseline background must be a non-black, non-saturated midtone so both
    // NaN black-out and +Inf white blow-out regressions are detectable.
    const QColor refMid = cleanBloom.pixelColor(nanX + 8, nanY);
    QVERIFY2(refMid.red() > 30 && refMid.red() < 220 &&
                 refMid.green() > 30 && refMid.green() < 220 &&
                 refMid.blue() > 30 && refMid.blue() < 220,
             "Baseline midtone must be strictly between black and white");

    for (int y = 0; y < height; ++y) {
      for (int x = 0; x < width; ++x) {
        // Non-finite pixels must sanitize identically to finite 0.0 everywhere,
        // including at the corrupt pixel coordinates themselves.
        const QColor zb = zeroedBloom.pixelColor(x, y);
        const QColor cb = corruptBloom.pixelColor(x, y);
        const int bloomZeroDiff = std::max({std::abs(zb.red() - cb.red()),
                                            std::abs(zb.green() - cb.green()),
                                            std::abs(zb.blue() - cb.blue())});
        QVERIFY2(bloomZeroDiff <= 1,
                 qPrintable(QString("Sanitized bloom pixel (%1,%2) differed from zeroed reference by %3")
                                .arg(x)
                                .arg(y)
                                .arg(bloomZeroDiff)));

        const QColor zt = zeroedTone.pixelColor(x, y);
        const QColor ct = corruptTone.pixelColor(x, y);
        const int toneZeroDiff = std::max({std::abs(zt.red() - ct.red()),
                                           std::abs(zt.green() - ct.green()),
                                           std::abs(zt.blue() - ct.blue())});
        QVERIFY2(toneZeroDiff <= 1,
                 qPrintable(QString("Sanitized tonemap pixel (%1,%2) differed from zeroed reference by %3")
                                .arg(x)
                                .arg(y)
                                .arg(toneZeroDiff)));

        if (!nearCorrupt(x, y, 4)) {
          const QColor a = cleanBloom.pixelColor(x, y);
          const int diff = std::max({std::abs(a.red() - cb.red()),
                                     std::abs(a.green() - cb.green()),
                                     std::abs(a.blue() - cb.blue())});
          QVERIFY2(diff <= 3,
                   qPrintable(QString("Bloom pixel (%1,%2) diverged from clean baseline by %3")
                                  .arg(x)
                                  .arg(y)
                                  .arg(diff)));
        }
        if (!nearCorrupt(x, y, 3)) {
          const QColor a = cleanTone.pixelColor(x, y);
          const int diff = std::max({std::abs(a.red() - ct.red()),
                                     std::abs(a.green() - ct.green()),
                                     std::abs(a.blue() - ct.blue())});
          QVERIFY2(diff <= 2,
                   qPrintable(QString("Tonemap pixel (%1,%2) diverged from clean baseline by %3")
                                  .arg(x)
                                  .arg(y)
                                  .arg(diff)));
        }
      }
    }

    post.reset();
  }

  void bloom13TapTentEnergyAndFireflyStability() {
    initializeShaders();
    auto testRhi = createTestRhi();
    auto &rhi = testRhi.rhi;
    QVERIFY2(rhi != nullptr, "PostFX bloom stability tests require a real GPU QRhi");

    PostFX3D post;
    constexpr int width = 128, height = 96;
    std::unique_ptr<QRhiTexture> input(
        rhi->newTexture(QRhiTexture::RGBA16F, {width, height}));
    QVERIFY(input->create());

    auto makeCanvas = [&]() {
      std::vector<qfloat16> buf(std::size_t(width) * height * 4);
      for (int y = 0; y < height; ++y) {
        for (int x = 0; x < width; ++x) {
          const bool impulse = x >= 62 && x < 66 && y >= 46 && y < 50;
          const std::array<float, 4> c{
              impulse ? 24.0f : 0.04f,
              impulse ? 18.0f : 0.04f,
              impulse ? 12.0f : 0.04f,
              1.0f};
          for (int ch = 0; ch < 4; ++ch) {
            buf[(std::size_t(y) * width + x) * 4 + ch] = qfloat16(c[ch]);
          }
        }
      }
      return buf;
    };

    auto renderBuffer = [&](const std::vector<qfloat16> &logical,
                            const schema::NativeGameEnvironment3D &env) -> QImage {
      auto physical = logical;
      if (rhi->isYUpInFramebuffer()) {
        for (int y = 0; y < height; ++y) {
          std::copy_n(logical.data() + std::size_t(y) * width * 4,
                      std::size_t(width) * 4,
                      physical.data() + std::size_t(height - 1 - y) * width * 4);
        }
      }
      QRhiCommandBuffer *cb = nullptr;
      if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess) {
        return {};
      }
      auto *upload = rhi->nextResourceUpdateBatch();
      upload->uploadTexture(
          input.get(),
          QRhiTextureUploadDescription({QRhiTextureUploadEntry(
              0, 0,
              QRhiTextureSubresourceUploadDescription(QByteArray(
                  reinterpret_cast<const char *>(physical.data()),
                  qsizetype(physical.size() * sizeof(qfloat16)))))}));
      cb->resourceUpdate(upload);
      auto *output = post.renderTyped(rhi.get(), cb, input.get(), {width, height}, env);
      QRhiReadbackResult result;
      auto *read = rhi->nextResourceUpdateBatch();
      read->readBackTexture(QRhiReadbackDescription(output), &result);
      cb->resourceUpdate(read);
      if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) {
        return {};
      }
      rhi->finish();
      QImage image(reinterpret_cast<const uchar *>(result.data.constData()),
                   width, height, QImage::Format_RGBA8888);
      image = image.copy();
      if (rhi->isYUpInFramebuffer()) {
        image = image.flipped(Qt::Vertical);
      }
      return image;
    };

    schema::NativeGameEnvironment3D env;
    env.postProcessing.enabled = true;
    env.postProcessing.toneMapping = "agx";
    env.postProcessing.antialias = "smaa";
    env.postProcessing.exposure = 1.0;
    env.postProcessing.bloom = schema::NativeGameEnvironment3DPostProcessingBloom{
        .threshold = 0.5, .softness = 0.1, .radius = 0.5, .intensity = 0.85};

    const auto impulseLogical = makeCanvas();
    const QImage halo = renderBuffer(impulseLogical, env);
    QVERIFY(!halo.isNull());
    QCOMPARE(post.completedPasses(), 13);
    QVERIFY(post.targetBytes() > 0);
    QVERIFY(post.targetBytes() <= PostFX3D::MaxTargetBytes);

    // Smooth monotonic radial bloom decay around the 4x4 center [62..65]x[46..49].
    const int centerR = halo.pixelColor(64, 48).red();
    const int nearR = halo.pixelColor(69, 48).red();
    const int midR = halo.pixelColor(74, 48).red();
    const int farR = halo.pixelColor(84, 48).red();
    const int cornerR = halo.pixelColor(4, 4).red();
    QVERIFY2(centerR > nearR && nearR > midR && midR > farR && farR >= cornerR,
             qPrintable(QString("Expected monotonic halo decay: center=%1 near=%2 mid=%3 far=%4 corner=%5")
                            .arg(centerR)
                            .arg(nearR)
                            .arg(midR)
                            .arg(farR)
                            .arg(cornerR)));
    QVERIFY2(nearR >= cornerR + 20,
             qPrintable(QString("Expected visible bloom halo near impulse: near=%1 corner=%2")
                            .arg(nearR)
                            .arg(cornerR)));

    // 4-way spatial symmetry around the exact center (63.5, 47.5).
    for (int d : {4, 8, 12}) {
      const QColor left = halo.pixelColor(63 - d, 47);
      const QColor right = halo.pixelColor(64 + d, 47);
      const QColor top = halo.pixelColor(63, 47 - d);
      const QColor bottom = halo.pixelColor(63, 48 + d);
      const int horizDiff = std::max({std::abs(left.red() - right.red()),
                                      std::abs(left.green() - right.green()),
                                      std::abs(left.blue() - right.blue())});
      const int vertDiff = std::max({std::abs(top.red() - bottom.red()),
                                     std::abs(top.green() - bottom.green()),
                                     std::abs(top.blue() - bottom.blue())});
      QVERIFY2(horizDiff <= 2,
               qPrintable(QString("Horizontal bloom asymmetry at d=%1: diff=%2").arg(d).arg(horizDiff)));
      QVERIFY2(vertDiff <= 2,
               qPrintable(QString("Vertical bloom asymmetry at d=%1: diff=%2").arg(d).arg(vertDiff)));
    }

    // Higher radius widens outer halo energy cleanly.
    auto narrowEnv = env;
    narrowEnv.postProcessing.bloom->radius = 0.1;
    auto wideEnv = env;
    wideEnv.postProcessing.bloom->radius = 0.9;
    const QImage narrowHalo = renderBuffer(impulseLogical, narrowEnv);
    const QImage wideHalo = renderBuffer(impulseLogical, wideEnv);
    QVERIFY2(wideHalo.pixelColor(76, 48).red() > narrowHalo.pixelColor(76, 48).red(),
             qPrintable(QString("Expected wider radius to spread outer halo: wide=%1 narrow=%2")
                            .arg(wideHalo.pixelColor(76, 48).red())
                            .arg(narrowHalo.pixelColor(76, 48).red())));

    // Karis-average firefly stability + adjacent NaN/Inf sanitization.
    auto hostileLogical = impulseLogical;
    const auto setPixel = [&](int x, int y, qfloat16 r, qfloat16 g, qfloat16 b) {
      const std::size_t idx = (std::size_t(y) * width + x) * 4;
      hostileLogical[idx + 0] = r;
      hostileLogical[idx + 1] = g;
      hostileLogical[idx + 2] = b;
      hostileLogical[idx + 3] = qfloat16(1.0f);
    };
    setPixel(24, 24, qfloat16(2000.0f), qfloat16(2000.0f), qfloat16(2000.0f)); // single-pixel firefly
    const qfloat16 qnan = std::bit_cast<qfloat16>(quint16(0x7e00));
    const qfloat16 pinf = std::bit_cast<qfloat16>(quint16(0x7c00));
    setPixel(60, 47, qnan, qnan, qnan); // adjacent to impulse
    setPixel(67, 48, pinf, pinf, pinf); // adjacent to impulse

    const QImage hostile = renderBuffer(hostileLogical, env);
    QVERIFY(!hostile.isNull());
    // Center impulse stays bright and finite (no NaN black-out).
    QVERIFY2(hostile.pixelColor(64, 48).red() > 180,
             qPrintable(QString("Impulse dimmed by adjacent NaN/Inf: %1")
                            .arg(hostile.pixelColor(64, 48).red())));
    // Far dark corner stays dark (no +Inf or firefly full-frame blow-out).
    QVERIFY2(std::abs(hostile.pixelColor(4, 90).red() - cornerR) <= 4,
             qPrintable(QString("Far corner corrupted by NaN/Inf/firefly: %1 vs %2")
                            .arg(hostile.pixelColor(4, 90).red())
                            .arg(cornerR)));
    // Karis average keeps a single-pixel 2000.0 firefly bounded at distance 12px.
    QVERIFY2(hostile.pixelColor(24, 36).red() < 140,
             qPrintable(QString("Single-pixel firefly blew out neighborhood: %1")
                            .arg(hostile.pixelColor(24, 36).red())));

    post.reset();
  }

  void scene2dBatchesSameAtlasSprites() {
    auto testRhi = createTestRhi();
    auto &rhi = testRhi.rhi;
    QVERIFY2(rhi != nullptr, "Scene2D batching tests require a real GPU QRhi");

    constexpr int width = 128, height = 96;
    std::unique_ptr<QRhiTexture> colorTex(rhi->newTexture(
        QRhiTexture::RGBA8, {width, height}, 1,
        QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
    QVERIFY(colorTex->create());
    QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
    std::unique_ptr<QRhiTextureRenderTarget> target(
        rhi->newTextureRenderTarget(rtDesc));
    std::unique_ptr<QRhiRenderPassDescriptor> pass(
        target->newCompatibleRenderPassDescriptor());
    target->setRenderPassDescriptor(pass.get());
    QVERIFY(target->create());

    // 2x1 atlas: left texel white, right texel white (tinted per sprite).
    QImage atlas(2, 1, QImage::Format_RGBA8888_Premultiplied);
    atlas.fill(Qt::white);
    auto images = std::make_shared<RenderImages>();
    images->emplace("atlas", atlas);

    schema::NativeGame2dDocument doc;
    doc.schemaVersion = 5;
    doc.engine = "native-cpp-1";
    doc.dimension = "2d";
    doc.id = "batch-test";
    doc.title = "Batch Test";
    doc.initialSceneId = "main";
    doc.camera2d = schema::NativeGame2dEntityCamera2d{
        .zoom = 1.0, .width = 16.0, .height = 12.0};
    schema::NativeGame2dAsset atlasAsset;
    atlasAsset.id = "atlas";
    atlasAsset.kind = schema::NativeGameAssetKind::Image;
    doc.assets.push_back(atlasAsset);
    schema::NativeGame2dScene mainScene;
    mainScene.id = "main";
    doc.scenes.push_back(mainScene);

    // 32 contiguous sprites sharing one atlas on layer 0 + 1 additive sprite breaking the batch.
    schema::NativeFrame2D frame;
    frame.tick = 1;
    frame.sceneId = "main";
    for (int i = 0; i < 32; ++i) {
      schema::NativeFrameEntity2D entity;
      entity.id = "sprite_" + std::to_string(i);
      const int col = i % 8;
      const int row = i / 8;
      entity.transform = {.x = -7.0 + col * 2.0,
                          .y = -4.5 + row * 3.0,
                          .rotation = 0.0,
                          .scaleX = 1.0,
                          .scaleY = 1.0};
      schema::NativeGame2dEntitySprite sprite;
      sprite.assetId = "atlas";
      sprite.width = 1.5;
      sprite.height = 1.5;
      sprite.layer = 0;
      sprite.tint = (i == 0) ? "#ff0000" : "#20a0ff";
      sprite.frame = schema::NativeGame2dEntitySpriteFrame{
          .x = i % 2, .y = 0, .width = 1, .height = 1};
      sprite.flipX = (i % 3 == 0);
      entity.sprite = sprite;
      frame.entities.push_back(std::move(entity));
    }
    {
      schema::NativeFrameEntity2D additive;
      additive.id = "additive_top";
      // Overlap sprite_0 (-7.0, -4.5) to verify additive blending & painter's order.
      additive.transform = {.x = -7.0, .y = -4.5, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
      schema::NativeGame2dEntitySprite sprite;
      sprite.assetId = "atlas";
      sprite.width = 1.5;
      sprite.height = 1.5;
      sprite.layer = 0;
      sprite.tint = "#00ff00";
      sprite.blend = schema::NativeGame2dEntitySpriteBlend::Additive;
      additive.sprite = sprite;
      frame.entities.push_back(std::move(additive));
    }

    Scene2D scene2d;
    auto renderScene = [&](const schema::NativeFrame2D &f, RenderReport &report) -> QImage {
      QRhiCommandBuffer *cb = nullptr;
      if (rhi->beginOffscreenFrame(&cb) != QRhi::FrameOpSuccess) {
        return {};
      }
      report = scene2d.renderTyped(rhi.get(), cb, target.get(), doc, f, images);
      QRhiReadbackResult readback;
      auto *read = rhi->nextResourceUpdateBatch();
      read->readBackTexture(QRhiReadbackDescription(colorTex.get()), &readback);
      cb->resourceUpdate(read);
      if (rhi->endOffscreenFrame() != QRhi::FrameOpSuccess) {
        return {};
      }
      rhi->finish();
      QImage image(reinterpret_cast<const uchar *>(readback.data.constData()),
                   width, height, QImage::Format_RGBA8888);
      image = image.copy();
      if (rhi->isYUpInFramebuffer()) {
        image = image.flipped(Qt::Vertical);
      }
      return image;
    };

    RenderReport report;
    const QImage firstImage = renderScene(frame, report);
    QVERIFY(!firstImage.isNull());
    QCOMPARE(report.entitiesRendered, std::size_t(33));
    QVERIFY2(report.drawCalls <= std::size_t(2),
             qPrintable(QString("Expected <= 2 batched draw calls for 32+1 sprites (empty HUD skipped), got %1")
                            .arg(report.drawCalls)));
    QCOMPARE(report.drawCalls, std::size_t(2));
    QCOMPARE(report.vertices.value_or(0), std::size_t(33 * 6));

    // Verify overlapping sprite_0 (#ff0000) + additive_top (#00ff00) produced yellow (#ffff00).
    // World (-7.0, -4.5) maps to screen x = (-7 + 8)/16 * 128 = 8, y = (6 - (-4.5))/12 * 96 = 84.
    const QColor overlap = firstImage.pixelColor(8, 84);
    QVERIFY2(overlap.red() > 220 && overlap.green() > 220 && overlap.blue() < 40,
             qPrintable(QString("Expected additive overlap yellow, got rgb(%1,%2,%3)")
                            .arg(overlap.red())
                            .arg(overlap.green())
                            .arg(overlap.blue())));
    // Verify a batched sprite (sprite_1 at world (-5.0, -4.5) -> screen (24, 84)) rendered cyan-blue.
    const QColor batched = firstImage.pixelColor(24, 84);
    QVERIFY2(batched.blue() > 200 && batched.green() > 120 && batched.red() < 60,
             qPrintable(QString("Expected batched sprite tint #20a0ff, got rgb(%1,%2,%3)")
                            .arg(batched.red())
                            .arg(batched.green())
                            .arg(batched.blue())));

    // Second frame reuses dynamic GPU buffers and verifies an interleaved additive sprite
    // splits batches cleanly without violating painter's order (16 alpha + 1 additive + 16 alpha = 3, empty HUD skipped).
    schema::NativeFrame2D splitFrame = frame;
    auto additiveEntity = splitFrame.entities.back();
    splitFrame.entities.pop_back();
    splitFrame.entities.insert(splitFrame.entities.begin() + 16, std::move(additiveEntity));
    splitFrame.tick = 2;

    RenderReport splitReport;
    const QImage secondImage = renderScene(splitFrame, splitReport);
    QVERIFY(!secondImage.isNull());
    QCOMPARE(splitReport.entitiesRendered, std::size_t(33));
    QCOMPARE(splitReport.drawCalls, std::size_t(3));
  }
};
QTEST_MAIN(PostFXTest)
#include "PostFXTest.moc"
