#include "render/Sky3D.h"
#include "NativeGameJsonCodec.h"
#include "boundary/RuntimeJsonCodec.h"
#include <QGuiApplication>
#include <QOffscreenSurface>
#include <QResource>
#include <QSurfaceFormat>
#if QT_CONFIG(vulkan)
#include <QVulkanInstance>
#endif
#include <algorithm>
#include <cctype>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <memory>
#include <qfloat16.h>
#include <rhi/qrhi.h>
#include <rhi/qrhi_platform.h>
#include <vector>
using namespace nodetool::game;
using Json = nlohmann::json;
#ifdef NATIVE_GAME_EMBEDDED_SKY_TEST
static void initializeSkyResources() {
  static bool initialized = false;
  if (!initialized) {
    Q_INIT_RESOURCE(game_pbr_shaders);
    initialized = true;
  }
}
#endif
namespace {
void require(bool value, const char *message) {
  if (!value) {
    throw std::runtime_error(message);
  }
}
QVector3D sample(const QByteArray &bytes, QVector3D direction, float mip) {
  const auto d = direction.normalized(),
             a = QVector3D(std::abs(d.x()), std::abs(d.y()), std::abs(d.z()));
  int face;
  if (a.x() > a.z()) {
    face = a.x() > a.y() ? (d.x() > 0 ? 0 : 3) : (d.y() > 0 ? 1 : 4);
  } else {
    face = a.z() > a.y() ? (d.z() > 0 ? 2 : 5) : (d.y() > 0 ? 1 : 4);
  }
  float u = 0, v = 0;
  switch (face) {
  case 0:
    u = d.z() / a.x();
    v = d.y() / a.x();
    break;
  case 1:
    u = -d.x() / a.y();
    v = -d.z() / a.y();
    break;
  case 2:
    u = -d.x() / a.z();
    v = d.y() / a.z();
    break;
  case 3:
    u = -d.z() / a.x();
    v = d.y() / a.x();
    break;
  case 4:
    u = -d.x() / a.y();
    v = d.z() / a.y();
    break;
  default:
    u = d.x() / a.z();
    v = d.y() / a.z();
  }
  const float filter = std::max(4 - mip, 0.F),
              size = std::exp2(std::max(mip, 4.F));
  u = (u * .5F + .5F) * (size - 2) + 1;
  v = (v * .5F + .5F) * (size - 2) + 1;
  if (face > 2) {
    v += size;
    face -= 3;
  }
  u += face * size + filter * 48;
  v += 4 * (256 - size);
  u -= .5F;
  v -= .5F;
  const int x = static_cast<int>(std::floor(u)),
            y = static_cast<int>(std::floor(v));
  const float fx = u - x, fy = v - y;
  const auto *pixels = reinterpret_cast<const qfloat16 *>(bytes.constData());
  const auto at = [&](int px, int py) {
    const int offset =
        (std::clamp(py, 0, 1023) * 768 + std::clamp(px, 0, 767)) * 4;
    return QVector3D(float(pixels[offset]), float(pixels[offset + 1]),
                     float(pixels[offset + 2]));
  };
  return (at(x, y) * (1 - fx) + at(x + 1, y) * fx) * (1 - fy) +
         (at(x, y + 1) * (1 - fx) + at(x + 1, y + 1) * fx) * fy;
}
float roughnessMip(float roughness) {
  if (roughness >= .8F) {
    return (1 - roughness) / .2F - 2;
  }
  if (roughness >= .4F) {
    return (.8F - roughness) * 3 / .4F - 1;
  }
  if (roughness >= .305F) {
    return (.4F - roughness) / .095F + 2;
  }
  if (roughness >= .21F) {
    return (.305F - roughness) / .095F + 3;
  }
  return -2 * std::log2(std::max(1.16F * roughness, 1e-10F));
}
Json compareProbes(const Json &actual, const Json &reference) {
  const auto &a = actual.at("probes"), &b = reference.at("probes");
  require(a.is_array() && b.is_array() && a.size() == b.size() &&
              a.size() >= 63,
          "Sky comparison must inspect the full ray/roughness matrix");
  double maximum = 0, relative = 0;
  for (std::size_t i = 0; i < a.size(); ++i) {
    for (int axis = 0; axis < 3; ++axis) {
      require(std::abs(a[i].at("direction").at(axis).get<double>() -
                       b[i].at("direction").at(axis).get<double>()) < 1e-6,
              "Sky comparison ray identity");
    }
    require(std::abs(a[i].at("roughness").get<double>() -
                     b[i].at("roughness").get<double>()) < 1e-6,
            "Sky comparison roughness identity");
    for (int channel = 0; channel < 3; ++channel) {
      const double value = a[i].at("rgb").at(channel),
                   expected = b[i].at("rgb").at(channel),
                   delta = std::abs(value - expected);
      require(std::isfinite(value) && std::isfinite(expected) &&
                  delta <= .00002 + .02 * std::abs(expected),
              "Sky radiance exceeds declared 2 percent plus 2e-5 float/backend "
              "tolerance");
      maximum = std::max(maximum, delta);
      relative = std::max(relative, delta / std::max(.001, std::abs(expected)));
    }
  }
  return {{"samples", a.size()},
          {"channels", a.size() * 3},
          {"maximumAbsolute", maximum},
          {"maximumRelative", relative}};
}
Json skyReportToJsonFull(const Sky3D &renderer) {
  Json out = boundary::skyReportToJson(renderer.reportTyped());
  out["builds"] = renderer.builds();
  out["textureBytes"] = renderer.textureBytes();
  out["enabled"] = renderer.enabled();
  out["maxMip"] = Sky3D::MaxMip;
  out["ggxSamples"] = Sky3D::GgxSamples;
  return out;
}
schema::NativeGameEnvironment3D decodeSkyEnvJson(const Json &environment) {
  auto typed = schema::fromJson_NativeGameEnvironment3D(environment);
  if (typed.omittedFields_.test(0)) {
    typed.background = "#12161e";
  }
  if (environment.is_object() && environment.contains("sky")) {
    const auto &skyJson = environment.at("sky");
    if (skyJson.is_object() && !skyJson.contains("kind")) {
      typed.sky = schema::NativeGameEnvironment3DSkyColor{"color"};
    }
  }
  return typed;
}

struct SkyTestRhi {
#if QT_CONFIG(vulkan)
  std::unique_ptr<QVulkanInstance> vulkanInstance;
#endif
  std::unique_ptr<QOffscreenSurface> surface;
  std::unique_ptr<QRhi> rhi;
  std::string backendName;
};

SkyTestRhi createSkyTestRhi(const std::string &backendOverride,
                            const QSurfaceFormat &glFormat) {
  SkyTestRhi out;
  std::string requested = backendOverride;
  if (requested.empty()) {
    requested = qgetenv("QSG_RHI_BACKEND").trimmed().toLower().toStdString();
  } else {
    std::transform(requested.begin(), requested.end(), requested.begin(),
                   [](unsigned char c) { return char(std::tolower(c)); });
  }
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
    instance->setExtensions(
        QRhiVulkanInitParams::preferredInstanceExtensions());
    if (debugLayer) {
      instance->setLayers({QByteArrayLiteral("VK_LAYER_KHRONOS_validation")});
    }
    require(instance->create(), "Vulkan instance creation");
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
#if QT_CONFIG(opengl)
    QRhiGles2InitParams params;
    params.format = glFormat;
    out.surface.reset(QRhiGles2InitParams::newFallbackSurface(glFormat));
    params.fallbackSurface = out.surface.get();
    out.rhi.reset(QRhi::create(QRhi::OpenGLES2, &params));
    if (out.rhi) {
      out.backendName = "OpenGLES2";
      return true;
    }
    out.surface.reset();
#else
    (void)glFormat;
#endif
    return false;
  };

  if (requested == "gl" || requested == "opengl" || requested == "gles2") {
    require(tryOpenGl(), "OpenGL sky probe is unavailable");
  } else if (requested == "metal") {
    require(tryMetal(), "Metal sky probe is unavailable");
  } else if (requested == "vulkan") {
    require(tryVulkan(), "Vulkan sky probe is unavailable");
  } else {
#ifdef Q_OS_MACOS
    require(tryMetal() || tryOpenGl(), "Actual GPU RHI creation");
#else
    require(tryVulkan() || tryOpenGl(), "Actual GPU RHI creation");
#endif
  }
  require(bool(out.rhi), "Actual GPU RHI creation");
  std::cout << "[rhi] backend=" << out.backendName << '\n' << std::flush;
  return out;
}

void runSkyGpuVerification(QRhi *rhi, const Json &sky,
                           const std::string &outputPrefix,
                           const char *outputDir, const char *configPath) {
  Json environment = {{"background", "#0b1018"}, {"sky", sky}};
  QVector3D sun(0, .5F, -1);
  if (configPath != nullptr) {
    std::ifstream config(configPath);
    Json input;
    config >> input;
    environment = input.at("environment");
    const auto &s = input.at("sun");
    sun = {s.at(0).get<float>(), s.at(1).get<float>(), s.at(2).get<float>()};
  }
  const auto typedEnvironment = decodeSkyEnvJson(environment);
  Sky3D renderer;
  QRhiCommandBuffer *commands = nullptr;
  require(rhi->beginOffscreenFrame(&commands) == QRhi::FrameOpSuccess,
          "GPU frame starts");
  renderer.prepareTyped(rhi, commands, typedEnvironment, sun);
  QRhiReadbackResult readback;
  bool completed = false;
  readback.completed = [&] { completed = true; };
  auto *read = rhi->nextResourceUpdateBatch();
  read->readBackTexture(QRhiReadbackDescription(renderer.environmentTexture()),
                        &readback);
  commands->resourceUpdate(read);
  require(rhi->endOffscreenFrame() == QRhi::FrameOpSuccess && completed,
          "Atlas GPU readback completes");
  require(readback.data.size() == 768 * 1024 * 8,
          "Half-float PMREM atlas size");
  const auto *half =
      reinterpret_cast<const qfloat16 *>(readback.data.constData());
  for (qsizetype i = 0; i < readback.data.size() / 2; ++i) {
    require(std::isfinite(float(half[i])),
            "Every PMREM atlas channel must be finite");
  }
  const auto first = skyReportToJsonFull(renderer);
  const auto atlasId = renderer.environmentTexture()->globalResourceId(),
             cubeId = renderer.cubeTexture()->globalResourceId();
  require(rhi->beginOffscreenFrame(&commands) == QRhi::FrameOpSuccess,
          "Cache frame starts");
  for (int i = 0; i < 120; ++i) {
    renderer.prepareTyped(rhi, commands, typedEnvironment, sun);
  }
  require(rhi->endOffscreenFrame() == QRhi::FrameOpSuccess,
          "Cache frame completes");
  require(skyReportToJsonFull(renderer) == first &&
              atlasId == renderer.environmentTexture()->globalResourceId() &&
              cubeId == renderer.cubeTexture()->globalResourceId(),
          "Steady sky frames retain builds and resources");
  auto changed = environment;
  changed["sky"]["intensity"] = .7;
  require(rhi->beginOffscreenFrame(&commands) == QRhi::FrameOpSuccess,
          "Intensity frame starts");
  renderer.prepareTyped(rhi, commands, decodeSkyEnvJson(changed), sun);
  require(rhi->endOffscreenFrame() == QRhi::FrameOpSuccess,
          "Intensity frame completes");
  require(renderer.builds() == first.at("builds").get<std::size_t>(),
          "Intensity changes do not rebuild PMREM");
  if (outputDir != nullptr) {
    Json probes = Json::array();
    const std::vector<QVector3D> directions = {
        {1, 0, 0},        {-1, 0, 0},       {0, 1, 0},
        {0, -1, 0},       {0, 0, 1},        {0, 0, -1},
        {.2F, .8F, -.6F}, {-.8F, .2F, .6F}, {.8F, -.2F, -.6F}};
    for (const auto direction : directions) {
      for (float roughness : {0.F, .1F, .21F, .305F, .4F, .8F, 1.F}) {
        const float mip = std::clamp(roughnessMip(roughness), -2.F, 8.F),
                    low = std::floor(mip), fraction = mip - low;
        const auto value =
            sample(readback.data, direction, low) * (1 - fraction) +
            sample(readback.data, direction, std::min(8.F, low + 1)) * fraction;
        probes.push_back(
            {{"direction", {direction.x(), direction.y(), direction.z()}},
             {"roughness", roughness},
             {"rgb", {value.x(), value.y(), value.z()}}});
      }
    }
    std::filesystem::path output(outputDir);
    std::filesystem::create_directories(output);
    std::ofstream raw(output / (outputPrefix + "-atlas.rgba16f"),
                      std::ios::binary);
    raw.write(readback.data.constData(), readback.data.size());
    std::ofstream report(output / (outputPrefix + "-sky.json"));
    report << Json{{"report", first}, {"probes", probes}}.dump(2) << '\n';
  }
  renderer.reset();
  require(renderer.textureBytes() == 0, "Sky reset releases its textures");
  require(rhi->beginOffscreenFrame(&commands) == QRhi::FrameOpSuccess,
          "Restore frame starts");
  renderer.prepareTyped(rhi, commands, typedEnvironment, sun);
  require(rhi->endOffscreenFrame() == QRhi::FrameOpSuccess,
          "Restore frame completes");
  require(renderer.builds() == 1, "Sky rebuilds after reset");
}
} // namespace
int main(int argc, char **argv) {
  if (argc == 4 && std::string(argv[1]) == "--compare") {
    try {
      std::ifstream nativeFile(argv[2]), referenceFile(argv[3]);
      Json native, reference;
      nativeFile >> native;
      referenceFile >> reference;
      const auto report = compareProbes(native, reference);
      native["probes"][0]["rgb"][0] = 1000000;
      bool rejected = false;
      try {
        compareProbes(native, reference);
      } catch (const std::exception &) {
        rejected = true;
      }
      require(rejected,
              "Deliberately invalid sky radiance must fail comparison");
      std::cout << report.dump() << '\n';
      return 0;
    } catch (const std::exception &error) {
      std::cerr << error.what() << '\n';
      return 1;
    }
  }
  QSurfaceFormat format;
  format.setVersion(3, 3);
  format.setProfile(QSurfaceFormat::CoreProfile);
  QSurfaceFormat::setDefaultFormat(format);
  QGuiApplication app(argc, argv);
  try {
    Json sky = {{"kind", "procedural"},
                {"turbidity", 6},
                {"rayleigh", 3},
                {"groundColor", "#0d0f12"},
                {"intensity", .35}};
    const auto decodedSky =
        schema::fromJson_NativeGameEnvironment3DSkyProcedural(sky);
    const auto day = proceduralSkyRadiance3DTyped(decodedSky, {0, .5F, -1},
                                                  {0, 1, 0}),
               ground = proceduralSkyRadiance3DTyped(decodedSky, {0, .5F, -1},
                                                     {0, -1, 0});
    require(std::isfinite(day.x()) && day.z() > day.x(),
            "Procedural daylight remains finite and blue");
    require(ground.x() > 0 && ground.x() < .01F && ground.z() > ground.x(),
            "Ground uses linearized authored RGB");
    bool rejected = false;
    try {
      proceduralSkyRadiance3DTyped(decodedSky, {0, 0, 0}, {0, 1, 0});
    } catch (const Error &) {
      rejected = true;
    }
    require(rejected, "Invalid sun direction rejected");

    // Typed proceduralSkyRadiance3DTyped parity and validation
    schema::NativeGameEnvironment3DSkyProcedural typedSky;
    typedSky.kind = "procedural";
    typedSky.turbidity = 6.0;
    typedSky.rayleigh = 3.0;
    typedSky.groundColor = "#0d0f12";
    typedSky.intensity = 0.35;
    const auto typedDay =
        proceduralSkyRadiance3DTyped(typedSky, {0, .5F, -1}, {0, 1, 0});
    const auto typedGround =
        proceduralSkyRadiance3DTyped(typedSky, {0, .5F, -1}, {0, -1, 0});
    require((typedDay - day).length() < 1e-6F,
            "Typed procedural daylight matches decoded JSON fixture");
    require((typedGround - ground).length() < 1e-6F,
            "Typed procedural ground matches decoded JSON fixture");

    const auto defaultDay = proceduralSkyRadiance3DTyped(
        schema::NativeGameEnvironment3DSkyProcedural{}, {0, .5F, -1},
        {0, 1, 0});
    require(std::isfinite(defaultDay.x()) && defaultDay.z() > defaultDay.x(),
            "Default-constructed typed sky produces finite blue daylight");

    bool typedSunRejected = false;
    try {
      proceduralSkyRadiance3DTyped(typedSky, {0, 0, 0}, {0, 1, 0});
    } catch (const Error &err) {
      typedSunRejected = (err.code == "validation_error");
    }
    require(typedSunRejected, "Typed API rejects zero sun direction");

    bool typedDirRejected = false;
    try {
      proceduralSkyRadiance3DTyped(typedSky, {0, .5F, -1}, {0, 0, 0});
    } catch (const Error &err) {
      typedDirRejected = (err.code == "validation_error");
    }
    require(typedDirRejected, "Typed API rejects zero ray direction");

    bool typedColorRejected = false;
    try {
      auto badSky = typedSky;
      badSky.groundColor = "not-a-color";
      proceduralSkyRadiance3DTyped(badSky, {0, .5F, -1}, {0, 1, 0});
    } catch (const Error &err) {
      typedColorRejected = (err.code == "validation_error");
    }
    require(typedColorRejected, "Typed API rejects invalid ground color");

    // Typed Sky3D::prepareTyped and Sky3D::reportTyped tests via Null RHI
    {
      Sky3D typedRenderer;
      const auto initialReport = typedRenderer.reportTyped();
      require(initialReport.mode == "none" && !initialReport.iblReady &&
                  initialReport.intensity == 0.F && initialReport.error.empty(),
              "Initial typed report is uninitialized none state");

      schema::NativeGameEnvironment3D invalidBgEnv;
      invalidBgEnv.background = "invalid-color";
      bool bgRejected = false;
      try {
        typedRenderer.prepareTyped(nullptr, nullptr, invalidBgEnv,
                                   {0, .5F, -1});
      } catch (const Error &err) {
        bgRejected = (err.code == "validation_error");
      }
      require(bgRejected, "prepareTyped rejects invalid background color");

      schema::NativeGameEnvironment3D unsupportedEnv;
      unsupportedEnv.sky = schema::OpaqueJson{"{\"kind\":\"hdri\"}"};
      bool unsupportedRejected = false;
      try {
        typedRenderer.prepareTyped(nullptr, nullptr, unsupportedEnv,
                                   {0, .5F, -1});
      } catch (const Error &err) {
        unsupportedRejected = (err.code == "unsupported");
      }
      require(unsupportedRejected,
              "prepareTyped rejects unsupported sky variant");

      schema::NativeGameEnvironment3D zeroSunEnv;
      zeroSunEnv.sky = typedSky;
      bool zeroSunRejected = false;
      try {
        typedRenderer.prepareTyped(nullptr, nullptr, zeroSunEnv, {0, 0, 0});
      } catch (const Error &err) {
        zeroSunRejected = (err.code == "validation_error");
      }
      require(zeroSunRejected,
              "prepareTyped rejects zero sun direction for procedural sky");

      if (argc < 4) {
#ifdef NATIVE_GAME_EMBEDDED_SKY_TEST
        initializeSkyResources();
        QRhiNullInitParams nullParams;
        std::unique_ptr<QRhi> nullRhi(QRhi::create(QRhi::Null, &nullParams));
        require(bool(nullRhi), "Null RHI creation for typed Sky3D tests");
        QRhiCommandBuffer *cb = nullptr;

        // Color sky via omitted sky optional
        schema::NativeGameEnvironment3D colorEnv;
        colorEnv.background = "#0b1018";
        require(nullRhi->beginOffscreenFrame(&cb) == QRhi::FrameOpSuccess,
                "Null RHI color sky frame starts");
        typedRenderer.prepareTyped(nullRhi.get(), cb, colorEnv, {0, .5F, -1});
        require(nullRhi->endOffscreenFrame() == QRhi::FrameOpSuccess,
                "Null RHI color sky frame completes");
        const auto colorReport = typedRenderer.reportTyped();
        require(colorReport.mode == "color" && !colorReport.iblReady &&
                    colorReport.intensity == 0.F && colorReport.error.empty(),
                "Omitted sky prepares typed color mode without IBL");
        require(typedRenderer.environmentTexture() == nullptr &&
                    typedRenderer.cubeTexture() != nullptr,
                "Color sky allocates fallback cube without PMREM atlas");
        require(typedRenderer.builds() == 0 && !typedRenderer.enabled() &&
                    typedRenderer.textureBytes() == 48 &&
                    Sky3D::MaxMip == 8 && Sky3D::GgxSamples == 256,
                "Color sky diagnostics preserved");

        // Explicit NativeGameEnvironment3DSkyColor variant
        colorEnv.sky = schema::NativeGameEnvironment3DSkyColor{"color"};
        require(nullRhi->beginOffscreenFrame(&cb) == QRhi::FrameOpSuccess,
                "Null RHI explicit color frame starts");
        typedRenderer.prepareTyped(nullRhi.get(), cb, colorEnv, {0, .5F, -1});
        require(nullRhi->endOffscreenFrame() == QRhi::FrameOpSuccess,
                "Null RHI explicit color frame completes");
        require(typedRenderer.reportTyped() == colorReport,
                "Explicit color variant matches omitted sky report");

        // Procedural sky via typed struct
        schema::NativeGameEnvironment3D procEnv;
        procEnv.background = "#0b1018";
        procEnv.sky = typedSky;
        require(nullRhi->beginOffscreenFrame(&cb) == QRhi::FrameOpSuccess,
                "Null RHI procedural sky frame starts");
        typedRenderer.prepareTyped(nullRhi.get(), cb, procEnv, {0, .5F, -1});
        require(nullRhi->endOffscreenFrame() == QRhi::FrameOpSuccess,
                "Null RHI procedural sky frame completes");
        const auto procReport = typedRenderer.reportTyped();
        require(procReport.mode == "procedural" && procReport.iblReady &&
                    std::abs(procReport.intensity - 0.35F) < 1e-6F &&
                    procReport.error.empty(),
                "Procedural sky reports iblReady and authored intensity");
        require(typedRenderer.environmentTexture() != nullptr &&
                    typedRenderer.cubeTexture() != nullptr &&
                    typedRenderer.sampler() != nullptr,
                "Procedural sky creates PMREM atlas, cube, and sampler");
        require(typedRenderer.builds() == 1 && typedRenderer.enabled() &&
                    typedRenderer.textureBytes() > 48,
                "Procedural sky diagnostics reflect PMREM build");

        // Steady frame cache hit and intensity-only update (no PMREM rebuild)
        auto intensityEnv = procEnv;
        std::get<schema::NativeGameEnvironment3DSkyProcedural>(
            *intensityEnv.sky)
            .intensity = 0.7;
        require(nullRhi->beginOffscreenFrame(&cb) == QRhi::FrameOpSuccess,
                "Null RHI intensity frame starts");
        typedRenderer.prepareTyped(nullRhi.get(), cb, procEnv, {0, .5F, -1});
        typedRenderer.prepareTyped(nullRhi.get(), cb, intensityEnv,
                                   {0, .5F, -1});
        require(nullRhi->endOffscreenFrame() == QRhi::FrameOpSuccess,
                "Null RHI intensity frame completes");
        require(typedRenderer.builds() == 1 &&
                    std::abs(typedRenderer.reportTyped().intensity - 0.7F) <
                        1e-6F,
                "Typed intensity change updates intensity without PMREM rebuild");

        // Sun direction change triggers PMREM rebuild
        require(nullRhi->beginOffscreenFrame(&cb) == QRhi::FrameOpSuccess,
                "Null RHI sun-change frame starts");
        typedRenderer.prepareTyped(nullRhi.get(), cb, intensityEnv,
                                   {0.3F, 0.8F, -0.5F});
        require(nullRhi->endOffscreenFrame() == QRhi::FrameOpSuccess,
                "Null RHI sun-change frame completes");
        require(typedRenderer.builds() == 2,
                "Sun direction change rebuilds PMREM");

        // Reset clears typed report and textures
        typedRenderer.reset();
        require(typedRenderer.reportTyped() == initialReport &&
                    typedRenderer.textureBytes() == 0 &&
                    typedRenderer.builds() == 0,
                "Reset returns typed report and counters to initial state");

        // Decoded empty sky object prepares color sky
        require(nullRhi->beginOffscreenFrame(&cb) == QRhi::FrameOpSuccess,
                "Null RHI empty sky frame starts");
        typedRenderer.prepareTyped(nullRhi.get(), cb,
                                   decodeSkyEnvJson(Json{{"sky", Json::object()}}),
                                   {0, .5F, -1});
        require(nullRhi->endOffscreenFrame() == QRhi::FrameOpSuccess,
                "Null RHI empty sky frame completes");
        require(typedRenderer.reportTyped().mode == "color" &&
                    !typedRenderer.reportTyped().iblReady,
                "Empty sky object decodes as color sky");

        bool decodedUnsupportedRejected = false;
        try {
          typedRenderer.prepareTyped(
              nullRhi.get(), cb,
              decodeSkyEnvJson(Json{{"sky", {{"kind", "hdri"}}}}),
              {0, .5F, -1});
        } catch (const Error &err) {
          decodedUnsupportedRejected = (err.code == "unsupported");
        }
        require(decodedUnsupportedRejected,
                "Decoded unsupported sky kind rejected");

        if (!qgetenv("QSG_RHI_BACKEND").trimmed().isEmpty() ||
            qEnvironmentVariableIntValue("QT_RHI_DEBUG_LAYER") != 0 ||
            qEnvironmentVariableIntValue("QSG_RHI_DEBUG_LAYER") != 0) {
          auto gpuRhi = createSkyTestRhi("", format);
          runSkyGpuVerification(gpuRhi.rhi.get(), sky, gpuRhi.backendName,
                                nullptr, nullptr);
        }
#endif
      }
    }
    if (argc >= 4) {
      if (std::string(argv[1]) == "embedded") {
#ifdef NATIVE_GAME_EMBEDDED_SKY_TEST
        initializeSkyResources();
#else
        throw std::runtime_error("Embedded sky resources are not linked");
#endif
      } else {
        require(QResource::registerResource(QString::fromLocal8Bit(argv[1])),
                "Sky shader test resource registration");
      }
      const std::string backend = argv[2];
      auto gpuRhi = createSkyTestRhi(backend, format);
      runSkyGpuVerification(gpuRhi.rhi.get(), sky, backend, argv[3],
                            argc >= 5 ? argv[4] : nullptr);
    }
    std::cout << "Procedural sky rays, PMREM, cache and reset passed\n";
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
