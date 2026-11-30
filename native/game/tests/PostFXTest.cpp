#include "render/PostFX3D.h"
#include "boundary/RuntimeJsonCodec.h"
#include "core/Error.h"
#include "document/Schema.h"
#include <QDir>
#include <QFile>
#include <QGuiApplication>
#include <QImage>
#include <QOffscreenSurface>
#include <QSurfaceFormat>
#include <QtTest>
#include <qfloat16.h>
#include <rhi/qrhi.h>
#include <rhi/qrhi_platform.h>
#include <array>
#include <bit>
#include <memory>
#include <string>
#include <vector>
static void initializeShaders() { Q_INIT_RESOURCE(game_pbr_shaders); }
using namespace nodetool::game;
namespace {
struct TestRhi {
  std::unique_ptr<QOffscreenSurface> surface;
  std::unique_ptr<QRhi> rhi;
};
TestRhi createTestRhi() {
  TestRhi out;
  QRhiGles2InitParams init;
#ifdef Q_OS_MACOS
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
    QVERIFY2(rhi != nullptr, "PostFX pixel tests require a real OpenGL QRhi");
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
      const auto report = postfxReportToJsonFull(post); QCOMPARE(post.completedPasses(), settings.contains("bloom") ? settings.contains("vignette") ? 18 : 17 : settings.contains("vignette") ? 5 : 4);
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
    QVERIFY2(rhi != nullptr, "PostFX typed tests require a real OpenGL QRhi");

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
        {"bloom", bloomEnv, {{"postProcessing", bloomJson}}, 17, true, false},
        {"vignette", vignetteEnv, {{"postProcessing", vignetteJson}}, 5, false, true},
        {"combined", combinedEnv, {{"postProcessing", combinedJson}}, 18, true, true},
        {"softness", softnessEnv, {{"postProcessing", softnessJson}}, 18, true, true},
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
};
QTEST_MAIN(PostFXTest)
#include "PostFXTest.moc"
