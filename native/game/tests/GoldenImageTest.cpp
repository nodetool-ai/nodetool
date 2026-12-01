#include "render/PostFX3D.h"
#include "render/Scene2D.h"
#include "render/Scene3D.h"
#include "render/Sky3D.h"
#include <QColor>
#include <QDir>
#include <QFileInfo>
#include <QGuiApplication>
#include <QImage>
#include <QOffscreenSurface>
#include <QQuaternion>
#include <QSurfaceFormat>
#include <rhi/qrhi.h>
#include <rhi/qrhi_platform.h>
#if QT_CONFIG(vulkan)
#include <QVulkanInstance>
#endif
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <iomanip>
#include <iostream>
#include <memory>
#include <numbers>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

static void initializeGoldenResources() {
  static const bool initialized = [] {
    Q_INIT_RESOURCE(game_shaders);
    Q_INIT_RESOURCE(game_pbr_shaders);
    Q_INIT_RESOURCE(game_postfx_assets);
    return true;
  }();
  (void)initialized;
}

namespace {

using namespace nodetool::game;

constexpr int kGoldenWidth = 256;
constexpr int kGoldenHeight = 256;
constexpr double kCrossBackendMinSsim = 0.990;
constexpr double kSameBackendMinSsim = 0.999;

// Thread affinity: main / Qt RHI render thread only.
struct OffscreenRhi {
#if QT_CONFIG(vulkan)
  std::unique_ptr<QVulkanInstance> vulkanInstance;
#endif
  std::unique_ptr<QOffscreenSurface> surface;
  std::unique_ptr<QRhi> rhi;
  std::string backendName;
  bool isReferenceBackend = false;
};

struct ImageMetrics {
  double ssim = 0.0;
  double rmse = 0.0;
  int maxDiff = 0;
};

struct GoldenSceneResult {
  std::string name;
  QImage image;
  RenderReport report;
};

struct CliOptions {
  bool updateGolden = false;
  std::filesystem::path goldenDir;
  std::filesystem::path diagnosticsDir;
  std::optional<double> minSsimOverride;
};

void require(bool condition, const std::string &message) {
  if (!condition) {
    throw std::runtime_error(message);
  }
}

std::array<double, 4> quatFromEulerDeg(float pitchDeg, float yawDeg, float rollDeg) {
  const QQuaternion q = QQuaternion::fromEulerAngles(pitchDeg, yawDeg, rollDeg).normalized();
  return {static_cast<double>(q.x()), static_cast<double>(q.y()), static_cast<double>(q.z()),
          static_cast<double>(q.scalar())};
}

// Compute RGB Structural Similarity Index (SSIM) over sliding 8x8 windows
// with C1 = (0.01 * 255)^2 and C2 = (0.03 * 255)^2.
double computeSsim(const QImage &aInput, const QImage &bInput) {
  require(!aInput.isNull() && !bInput.isNull(), "computeSsim requires non-null images");
  require(aInput.size() == bInput.size(), "computeSsim requires identical image dimensions");
  const QImage a = aInput.convertToFormat(QImage::Format_RGBA8888);
  const QImage b = bInput.convertToFormat(QImage::Format_RGBA8888);
  const int width = a.width();
  const int height = a.height();
  constexpr int kWindow = 8;
  require(width >= kWindow && height >= kWindow, "computeSsim requires images at least 8x8 pixels");

  constexpr double kC1 = (0.01 * 255.0) * (0.01 * 255.0);
  constexpr double kC2 = (0.03 * 255.0) * (0.03 * 255.0);
  constexpr double kN = static_cast<double>(kWindow * kWindow);
  constexpr double kInvN = 1.0 / kN;
  constexpr double kInvNm1 = 1.0 / (kN - 1.0);

  const int windowsX = width - kWindow + 1;
  const int windowsY = height - kWindow + 1;
  double ssimSum = 0.0;

  for (int c = 0; c < 3; ++c) {
    for (int wy = 0; wy < windowsY; ++wy) {
      for (int wx = 0; wx < windowsX; ++wx) {
        double sumA = 0.0;
        double sumB = 0.0;
        for (int dy = 0; dy < kWindow; ++dy) {
          const uchar *rowA = a.constScanLine(wy + dy) + wx * 4 + c;
          const uchar *rowB = b.constScanLine(wy + dy) + wx * 4 + c;
          for (int dx = 0; dx < kWindow; ++dx) {
            sumA += static_cast<double>(rowA[dx * 4]);
            sumB += static_cast<double>(rowB[dx * 4]);
          }
        }
        const double muA = sumA * kInvN;
        const double muB = sumB * kInvN;

        double varA = 0.0;
        double varB = 0.0;
        double covAB = 0.0;
        for (int dy = 0; dy < kWindow; ++dy) {
          const uchar *rowA = a.constScanLine(wy + dy) + wx * 4 + c;
          const uchar *rowB = b.constScanLine(wy + dy) + wx * 4 + c;
          for (int dx = 0; dx < kWindow; ++dx) {
            const double da = static_cast<double>(rowA[dx * 4]) - muA;
            const double db = static_cast<double>(rowB[dx * 4]) - muB;
            varA += da * da;
            varB += db * db;
            covAB += da * db;
          }
        }
        varA *= kInvNm1;
        varB *= kInvNm1;
        covAB *= kInvNm1;

        const double num = (2.0 * muA * muB + kC1) * (2.0 * covAB + kC2);
        const double den = (muA * muA + muB * muB + kC1) * (varA + varB + kC2);
        ssimSum += num / den;
      }
    }
  }

  const double totalWindows = static_cast<double>(windowsX) * static_cast<double>(windowsY) * 3.0;
  return ssimSum / totalWindows;
}

ImageMetrics compareImages(const QImage &actualInput, const QImage &goldenInput) {
  require(!actualInput.isNull() && !goldenInput.isNull(), "compareImages requires non-null images");
  require(actualInput.size() == goldenInput.size(),
          "compareImages requires identical image dimensions");
  const QImage actual = actualInput.convertToFormat(QImage::Format_RGBA8888);
  const QImage golden = goldenInput.convertToFormat(QImage::Format_RGBA8888);

  const int width = actual.width();
  const int height = actual.height();
  double sumSqDiff = 0.0;
  int maxDiff = 0;

  for (int y = 0; y < height; ++y) {
    const uchar *rowA = actual.constScanLine(y);
    const uchar *rowG = golden.constScanLine(y);
    for (int x = 0; x < width; ++x) {
      for (int c = 0; c < 3; ++c) {
        const int diff =
            std::abs(static_cast<int>(rowA[x * 4 + c]) - static_cast<int>(rowG[x * 4 + c]));
        if (diff > maxDiff) {
          maxDiff = diff;
        }
        sumSqDiff += static_cast<double>(diff) * static_cast<double>(diff);
      }
    }
  }

  const double channelCount = static_cast<double>(width) * static_cast<double>(height) * 3.0;
  ImageMetrics metrics;
  metrics.ssim = computeSsim(actual, golden);
  metrics.rmse = std::sqrt(sumSqDiff / channelCount);
  metrics.maxDiff = maxDiff;
  return metrics;
}

QImage buildDiffImage(const QImage &actualInput, const QImage &goldenInput) {
  const QImage actual = actualInput.convertToFormat(QImage::Format_RGBA8888);
  const QImage golden = goldenInput.convertToFormat(QImage::Format_RGBA8888);
  QImage diff(actual.size(), QImage::Format_RGBA8888);
  for (int y = 0; y < actual.height(); ++y) {
    const uchar *rowA = actual.constScanLine(y);
    const uchar *rowG = golden.constScanLine(y);
    uchar *rowD = diff.scanLine(y);
    for (int x = 0; x < actual.width(); ++x) {
      for (int c = 0; c < 3; ++c) {
        const int delta =
            std::abs(static_cast<int>(rowA[x * 4 + c]) - static_cast<int>(rowG[x * 4 + c]));
        rowD[x * 4 + c] = static_cast<uchar>(std::min(255, delta * 4));
      }
      rowD[x * 4 + 3] = 255;
    }
  }
  return diff;
}

void runSsimSelfTest() {
  QImage pattern(kGoldenWidth, kGoldenHeight, QImage::Format_RGBA8888);
  QImage inverted(kGoldenWidth, kGoldenHeight, QImage::Format_RGBA8888);
  for (int y = 0; y < kGoldenHeight; ++y) {
    uchar *rowP = pattern.scanLine(y);
    uchar *rowI = inverted.scanLine(y);
    for (int x = 0; x < kGoldenWidth; ++x) {
      const bool checker = ((x / 16) + (y / 16)) % 2 == 0;
      const int dx = x - kGoldenWidth / 2;
      const int dy = y - kGoldenHeight / 2;
      const bool ring = (dx * dx + dy * dy) < (68 * 68) && (dx * dx + dy * dy) > (32 * 32);
      const uchar r = static_cast<uchar>(ring ? 245 : (checker ? x : 255 - x));
      const uchar g = static_cast<uchar>(ring ? 40 : y);
      const uchar b = static_cast<uchar>(checker ? 220 : 30);
      rowP[x * 4 + 0] = r;
      rowP[x * 4 + 1] = g;
      rowP[x * 4 + 2] = b;
      rowP[x * 4 + 3] = 255;

      rowI[x * 4 + 0] = static_cast<uchar>(255 - r);
      rowI[x * 4 + 1] = static_cast<uchar>(255 - g);
      rowI[x * 4 + 2] = static_cast<uchar>(255 - b);
      rowI[x * 4 + 3] = 255;
    }
  }

  const ImageMetrics selfMetrics = compareImages(pattern, pattern);
  require(std::abs(selfMetrics.ssim - 1.0) <= 1e-12,
          "SSIM self-test failed: identical image SSIM != 1.0 (got " +
              std::to_string(selfMetrics.ssim) + ")");
  require(selfMetrics.rmse == 0.0 && selfMetrics.maxDiff == 0,
          "SSIM self-test failed: identical image must have 0 RMSE and 0 maxDiff");

  const ImageMetrics invMetrics = compareImages(pattern, inverted);
  require(invMetrics.ssim < 0.2, "SSIM self-test failed: inverted image SSIM must be < 0.2 (got " +
                                     std::to_string(invMetrics.ssim) + ")");
  require(invMetrics.maxDiff > 200,
          "SSIM self-test failed: inverted image maxDiff unexpectedly low");

  std::cout << std::fixed << std::setprecision(6)
            << "[self-test] SSIM(img, img)=" << selfMetrics.ssim
            << " SSIM(img, inverted)=" << invMetrics.ssim << " (RMSE=" << std::setprecision(2)
            << invMetrics.rmse << ", maxDiff=" << invMetrics.maxDiff << ") OK\n";
}

OffscreenRhi createOffscreenRhi() {
  OffscreenRhi out;
  const QByteArray requested = qgetenv("QSG_RHI_BACKEND").trimmed().toLower();

  const auto tryMetal = [&]() -> bool {
#ifdef Q_OS_MACOS
    QRhiMetalInitParams params;
    out.rhi.reset(QRhi::create(QRhi::Metal, &params));
    if (out.rhi) {
      out.backendName = "Metal";
      out.isReferenceBackend = true;
      return true;
    }
#endif
    return false;
  };

  const auto tryVulkan = [&]() -> bool {
#if QT_CONFIG(vulkan)
    auto instance = std::make_unique<QVulkanInstance>();
    if (!instance->create()) {
      return false;
    }
    QRhiVulkanInitParams params;
    params.inst = instance.get();
    out.rhi.reset(QRhi::create(QRhi::Vulkan, &params));
    if (out.rhi) {
      out.vulkanInstance = std::move(instance);
      out.backendName = "Vulkan";
      out.isReferenceBackend = false;
      return true;
    }
#endif
    return false;
  };

  const auto tryOpenGl = [&]() -> bool {
    QRhiGles2InitParams params;
#ifdef Q_OS_MACOS
    if (QGuiApplication::platformName() == QLatin1String("offscreen")) {
      return false;
    }
    QSurfaceFormat format;
    format.setVersion(3, 3);
    format.setProfile(QSurfaceFormat::CoreProfile);
    params.format = format;
    out.surface.reset(QRhiGles2InitParams::newFallbackSurface(format));
#else
    out.surface.reset(QRhiGles2InitParams::newFallbackSurface());
#endif
    params.fallbackSurface = out.surface.get();
    out.rhi.reset(QRhi::create(QRhi::OpenGLES2, &params));
    if (out.rhi) {
      out.backendName = "OpenGLES2";
      out.isReferenceBackend = false;
      return true;
    }
    out.surface.reset();
    return false;
  };

  if (requested == "metal") {
    (void)tryMetal();
  } else if (requested == "vulkan") {
    (void)tryVulkan();
  } else if (requested == "opengl" || requested == "gles2") {
    (void)tryOpenGl();
  } else {
#ifdef Q_OS_MACOS
    if (!tryMetal()) {
      (void)tryOpenGl();
    }
#else
    if (!tryOpenGl()) {
      (void)tryVulkan();
    }
#endif
  }

  require(out.rhi != nullptr, "Failed to create offscreen QRhi backend (QSG_RHI_BACKEND='" +
                                  requested.toStdString() + "', platform='" +
                                  QGuiApplication::platformName().toStdString() + "')");
  return out;
}

template <typename RenderFn>
QImage renderOffscreenTarget(QRhi *rhi, int width, int height, RenderFn &&renderFn) {
  std::unique_ptr<QRhiTexture> colorTex(
      rhi->newTexture(QRhiTexture::RGBA8, QSize(width, height), 1,
                      QRhiTexture::RenderTarget | QRhiTexture::UsedAsTransferSource));
  require(colorTex->create(), "Offscreen RGBA8 render target texture creation failed");

  QRhiTextureRenderTargetDescription rtDesc{QRhiColorAttachment(colorTex.get())};
  std::unique_ptr<QRhiTextureRenderTarget> target(rhi->newTextureRenderTarget(rtDesc));
  std::unique_ptr<QRhiRenderPassDescriptor> passDesc(target->newCompatibleRenderPassDescriptor());
  target->setRenderPassDescriptor(passDesc.get());
  require(target->create(), "Offscreen render target creation failed");

  QRhiCommandBuffer *cb = nullptr;
  require(rhi->beginOffscreenFrame(&cb) == QRhi::FrameOpSuccess,
          "QRhi::beginOffscreenFrame failed");
  renderFn(cb, target.get());

  QRhiReadbackResult readback;
  auto *readBatch = rhi->nextResourceUpdateBatch();
  readBatch->readBackTexture(QRhiReadbackDescription(colorTex.get()), &readback);
  cb->resourceUpdate(readBatch);

  require(rhi->endOffscreenFrame() == QRhi::FrameOpSuccess, "QRhi::endOffscreenFrame failed");
  rhi->finish();
  require(!readback.data.isEmpty() && readback.pixelSize == QSize(width, height),
          "Offscreen texture readback returned unexpected size");

  QImage image(reinterpret_cast<const uchar *>(readback.data.constData()), width, height,
               QImage::Format_RGBA8888);
  image = image.copy();
  if (rhi->isYUpInFramebuffer()) {
    image = image.flipped(Qt::Vertical);
  }
  return image;
}

void appendBoxGeometry(ModelPrimitive &prim, std::array<float, 3> center,
                       std::array<float, 3> halfExtents, std::uint16_t jointIndex) {
  struct FaceSpec {
    std::array<float, 3> normal;
    std::array<std::array<float, 3>, 4> corners;
  };
  const float hx = halfExtents[0];
  const float hy = halfExtents[1];
  const float hz = halfExtents[2];
  const std::array<FaceSpec, 6> faces = {{
      {{0.0F, 0.0F, 1.0F}, {{{-hx, -hy, hz}, {hx, -hy, hz}, {hx, hy, hz}, {-hx, hy, hz}}}},
      {{0.0F, 0.0F, -1.0F}, {{{hx, -hy, -hz}, {-hx, -hy, -hz}, {-hx, hy, -hz}, {hx, hy, -hz}}}},
      {{1.0F, 0.0F, 0.0F}, {{{hx, -hy, hz}, {hx, -hy, -hz}, {hx, hy, -hz}, {hx, hy, hz}}}},
      {{-1.0F, 0.0F, 0.0F}, {{{-hx, -hy, -hz}, {-hx, -hy, hz}, {-hx, hy, hz}, {-hx, hy, -hz}}}},
      {{0.0F, 1.0F, 0.0F}, {{{-hx, hy, hz}, {hx, hy, hz}, {hx, hy, -hz}, {-hx, hy, -hz}}}},
      {{0.0F, -1.0F, 0.0F}, {{{-hx, -hy, -hz}, {hx, -hy, -hz}, {hx, -hy, hz}, {-hx, -hy, hz}}}},
  }};
  const std::array<std::array<float, 2>, 4> uvs = {{{0, 0}, {1, 0}, {1, 1}, {0, 1}}};

  for (const auto &face : faces) {
    const auto baseIndex = static_cast<std::uint32_t>(prim.vertices.size());
    for (std::size_t i = 0; i < 4; ++i) {
      ModelVertex v;
      v.position = {center[0] + face.corners[i][0], center[1] + face.corners[i][1],
                    center[2] + face.corners[i][2]};
      v.normal = face.normal;
      v.uv = uvs[i];
      v.joints = {jointIndex, 0, 0, 0};
      v.weights = {1.0F, 0.0F, 0.0F, 0.0F};
      prim.vertices.push_back(v);
    }
    prim.indices.push_back(baseIndex + 0);
    prim.indices.push_back(baseIndex + 1);
    prim.indices.push_back(baseIndex + 2);
    prim.indices.push_back(baseIndex + 0);
    prim.indices.push_back(baseIndex + 2);
    prim.indices.push_back(baseIndex + 3);
  }
}

Matrix4 translationMatrix(float tx, float ty, float tz) {
  Matrix4 m = identityMatrix();
  m[12] = tx;
  m[13] = ty;
  m[14] = tz;
  return m;
}

// Scene 1: 3D PBR primitives (metallic + rough + emissive) on a lit floor
// with directional CSM shadows + procedural sky + AgX + 13-tap bloom + SMAA.
GoldenSceneResult renderScene1PbrShadows(QRhi *rhi) {
  auto models = std::make_shared<SceneModels3D>();
  auto images = std::make_shared<RenderImages>();
  auto fonts = std::make_shared<RenderFonts>();

  schema::NativeGame3dDocument doc;
  doc.schemaVersion = 5;
  doc.engine = "native-cpp-1";
  doc.dimension = "3d";
  doc.id = "golden-pbr-shadows";
  doc.title = "Golden PBR Shadows";
  doc.revision = 1;
  doc.initialSceneId = "main";

  schema::NativeGameEnvironment3D env;
  env.background = "#18202c";
  env.ambient.color = "#c8d8f0";
  env.ambient.intensity = 0.25;
  schema::NativeGameEnvironment3DSkyProcedural sky;
  sky.kind = "procedural";
  sky.turbidity = 2.6;
  sky.rayleigh = 1.4;
  sky.sunEntityId = "sun";
  sky.groundColor = "#242c38";
  env.sky = sky;
  env.shadows.enabled = true;
  env.shadows.mapSize = int64_t(1024);
  env.shadows.extent = 12.0;
  schema::NativeGameEnvironment3DShadowsCascades cascades;
  cascades.count = 2;
  cascades.split = 0.5;
  cascades.maxDistance = 24.0;
  env.shadows.cascades = cascades;
  env.postProcessing.enabled = true;
  env.postProcessing.toneMapping = "agx";
  env.postProcessing.antialias = "smaa";
  env.postProcessing.exposure = 1.05;
  env.postProcessing.bloom = schema::NativeGameEnvironment3DPostProcessingBloom{
      .threshold = 0.65, .softness = 0.15, .radius = 0.45, .intensity = 0.65};

  schema::NativeGameFixedCamera cam;
  cam.position = {0.0, 2.7, 7.0};
  cam.target = {0.0, 0.85, 0.0};
  cam.fov = 42.0;
  cam.near = 0.1;
  cam.far = 80.0;

  schema::NativeFrameEntity3D sun;
  sun.id = "sun";
  sun.transform.position = {0.0, 8.0, 4.0};
  sun.transform.rotation = quatFromEulerDeg(-38.0F, -32.0F, 0.0F);
  schema::NativeGameLight3DDirectional sunLight;
  sunLight.kind = "directional";
  sunLight.color = "#fff2dc";
  sunLight.intensity = 3.2;
  sunLight.castShadow = true;
  sun.light3d = sunLight;

  schema::NativeFrameEntity3D floor;
  floor.id = "floor";
  floor.transform.position = {0.0, -0.25, 0.0};
  schema::NativeGameVisualPrimitive floorVis;
  floorVis.kind = "primitive";
  floorVis.shape = schema::NativeGameVisualPrimitiveShape::Box;
  floorVis.size = {14.0, 0.5, 14.0};
  floorVis.castShadow = false;
  floorVis.receiveShadow = true;
  schema::NativeGameMaterial3D floorMat;
  floorMat.color = "#7a828c";
  floorMat.metalness = 0.05;
  floorMat.roughness = 0.88;
  floorVis.material = floorMat;
  floor.visual = floorVis;

  schema::NativeFrameEntity3D metallicSphere;
  metallicSphere.id = "metallic-sphere";
  metallicSphere.transform.position = {-2.0, 0.9, 0.2};
  schema::NativeGameVisualPrimitive sphereVis;
  sphereVis.kind = "primitive";
  sphereVis.shape = schema::NativeGameVisualPrimitiveShape::Sphere;
  sphereVis.size = {1.8, 1.8, 1.8};
  sphereVis.castShadow = true;
  sphereVis.receiveShadow = true;
  schema::NativeGameMaterial3D sphereMat;
  sphereMat.color = "#eab952";
  sphereMat.metalness = 0.96;
  sphereMat.roughness = 0.14;
  sphereVis.material = sphereMat;
  metallicSphere.visual = sphereVis;

  schema::NativeFrameEntity3D roughBox;
  roughBox.id = "rough-box";
  roughBox.transform.position = {0.0, 0.85, -0.35};
  roughBox.transform.rotation = quatFromEulerDeg(0.0F, 28.0F, 0.0F);
  schema::NativeGameVisualPrimitive boxVis;
  boxVis.kind = "primitive";
  boxVis.shape = schema::NativeGameVisualPrimitiveShape::Box;
  boxVis.size = {1.6, 1.7, 1.6};
  boxVis.castShadow = true;
  boxVis.receiveShadow = true;
  schema::NativeGameMaterial3D boxMat;
  boxMat.color = "#c94632";
  boxMat.metalness = 0.0;
  boxMat.roughness = 0.88;
  boxVis.material = boxMat;
  roughBox.visual = boxVis;

  schema::NativeFrameEntity3D emissiveBeacon;
  emissiveBeacon.id = "emissive-beacon";
  emissiveBeacon.transform.position = {2.05, 1.05, 0.25};
  schema::NativeGameVisualPrimitive beaconVis;
  beaconVis.kind = "primitive";
  beaconVis.shape = schema::NativeGameVisualPrimitiveShape::Capsule;
  beaconVis.size = {1.15, 2.0, 1.15};
  beaconVis.castShadow = true;
  beaconVis.receiveShadow = true;
  schema::NativeGameMaterial3D beaconMat;
  beaconMat.color = "#1c3848";
  beaconMat.metalness = 0.1;
  beaconMat.roughness = 0.25;
  beaconMat.emissive = "#58f2ff";
  beaconVis.material = beaconMat;
  emissiveBeacon.visual = beaconVis;

  schema::NativeFrame3D frame;
  frame.dimension = "3d";
  frame.tick = 1;
  frame.generation = 1;
  frame.sceneId = "main";
  frame.environment = env;
  frame.camera = cam;
  frame.entities = {sun, floor, metallicSphere, roughBox, emissiveBeacon};

  Scene3D scene3d;
  RenderReport report;
  QImage image = renderOffscreenTarget(
      rhi, kGoldenWidth, kGoldenHeight, [&](QRhiCommandBuffer *cb, QRhiRenderTarget *target) {
        report = scene3d.renderTyped(rhi, cb, target, doc, frame, models, images, fonts);
      });

  require(report.entitiesRendered == 4, "scene3d_pbr_shadows: expected 4 rendered entities");
  require(report.postfx.has_value() && report.postfx->active && report.postfx->bloom,
          "scene3d_pbr_shadows: expected active AgX + bloom PostFX");
  require(report.sky.has_value() && report.sky->iblReady,
          "scene3d_pbr_shadows: expected procedural sky IBL ready");
  require(std::stoull(report.extras.at("shadowLayers").raw) == 2,
          "scene3d_pbr_shadows: expected 2 CSM shadow layers");
  require(std::stoull(report.extras.at("shadowDrawCalls").raw) >= 2,
          "scene3d_pbr_shadows: expected CSM shadow draw calls");

  return {"scene3d_pbr_shadows", std::move(image), std::move(report)};
}

// Scene 2: 3D GPU-skinned animated rigged mesh at t = 0.35 with directional
// shadow and procedural sky.
GoldenSceneResult renderScene2SkinnedPose(QRhi *rhi) {
  // 3-joint articulated statue/bot:
  // Joint 0 = pelvis/base (stationary), Joint 1 = torso (leans + twists),
  // Joint 2 = arm/crest (swings upward & outward at t = 0.35).
  auto riggedModel = std::make_shared<PreparedModel>();
  riggedModel->source = {
      {"nodes", AssetJson::array({AssetJson::object(), AssetJson::object(), AssetJson::object()})}};

  ModelMaterial torsoMat;
  torsoMat.color = {0.22F, 0.45F, 0.88F, 1.0F};
  torsoMat.metallic = 0.35F;
  torsoMat.roughness = 0.42F;
  riggedModel->materials.push_back(torsoMat);

  ModelMaterial accentMat;
  accentMat.color = {0.96F, 0.56F, 0.16F, 1.0F};
  accentMat.emissive = {0.25F, 0.10F, 0.02F};
  accentMat.emissiveStrength = 1.0F;
  accentMat.metallic = 0.25F;
  accentMat.roughness = 0.32F;
  riggedModel->materials.push_back(accentMat);

  ModelPrimitive bodyPrim;
  bodyPrim.material = 0;
  // Base block bound to joint 0, centered at (0, 0.5, 0)
  appendBoxGeometry(bodyPrim, {0.0F, 0.5F, 0.0F}, {0.55F, 0.5F, 0.45F}, 0);
  // Upper torso block bound to joint 1, centered at (0, 1.55, 0)
  appendBoxGeometry(bodyPrim, {0.0F, 1.55F, 0.0F}, {0.65F, 0.55F, 0.40F}, 1);

  ModelPrimitive armPrim;
  armPrim.material = 1;
  // Articulated arm/crest bound to joint 2, extending along +X from shoulder (0.65, 2.0, 0)
  appendBoxGeometry(armPrim, {1.25F, 2.05F, 0.0F}, {0.72F, 0.24F, 0.24F}, 2);
  // Head/beacon block also bound to joint 2
  appendBoxGeometry(armPrim, {0.0F, 2.45F, 0.0F}, {0.36F, 0.34F, 0.36F}, 2);

  riggedModel->meshes = {{bodyPrim, armPrim}};

  // Bind-pose hierarchy: node 0 at (0, 0, 0), node 1 at (0, 1.0, 0), node 2 at (0, 1.0, 0)
  // relative.
  ModelNode rootNode;
  rootNode.local = identityMatrix();
  rootNode.children = {1};
  rootNode.mesh = 0;
  rootNode.skin = 0;

  ModelNode torsoNode;
  torsoNode.local = translationMatrix(0.0F, 1.0F, 0.0F);
  torsoNode.children = {2};

  ModelNode armNode;
  armNode.local = translationMatrix(0.0F, 1.0F, 0.0F);

  riggedModel->nodes = {rootNode, torsoNode, armNode};
  riggedModel->roots = {0};

  ModelSkin skin;
  skin.joints = {0, 1, 2};
  skin.inverseBind = {
      identityMatrix(),
      translationMatrix(0.0F, -1.0F, 0.0F),
      translationMatrix(0.0F, -2.0F, 0.0F),
  };
  riggedModel->skins.push_back(skin);

  ModelAnimation clip;
  clip.name = "hero_wave";
  clip.duration = 1.0F;

  // Joint 1: steady lateral lean + yaw turn from t=0.0 to t=1.0
  AnimationChannel torsoRot;
  torsoRot.node = 1;
  torsoRot.path = "rotation";
  torsoRot.interpolation = "LINEAR";
  torsoRot.times = {0.0F, 0.5F, 1.0F};
  const QQuaternion qTorso0 = QQuaternion::fromEulerAngles(0.0F, -20.0F, 12.0F).normalized();
  const QQuaternion qTorsoMid = QQuaternion::fromEulerAngles(8.0F, 28.0F, -18.0F).normalized();
  const QQuaternion qTorso1 = QQuaternion::fromEulerAngles(0.0F, -20.0F, 12.0F).normalized();
  torsoRot.values = {
      {qTorso0.x(), qTorso0.y(), qTorso0.z(), qTorso0.scalar()},
      {qTorsoMid.x(), qTorsoMid.y(), qTorsoMid.z(), qTorsoMid.scalar()},
      {qTorso1.x(), qTorso1.y(), qTorso1.z(), qTorso1.scalar()},
  };
  clip.channels.push_back(torsoRot);

  // Joint 1: vertical hop
  AnimationChannel torsoTrans;
  torsoTrans.node = 1;
  torsoTrans.path = "translation";
  torsoTrans.interpolation = "LINEAR";
  torsoTrans.times = {0.0F, 0.5F, 1.0F};
  torsoTrans.values = {
      {0.0F, 1.0F, 0.0F, 0.0F},
      {0.15F, 1.25F, 0.1F, 0.0F},
      {0.0F, 1.0F, 0.0F, 0.0F},
  };
  clip.channels.push_back(torsoTrans);

  // Joint 2: dramatic arm raise/wave
  AnimationChannel armRot;
  armRot.node = 2;
  armRot.path = "rotation";
  armRot.interpolation = "LINEAR";
  armRot.times = {0.0F, 0.5F, 1.0F};
  const QQuaternion qArm0 = QQuaternion::fromEulerAngles(0.0F, 0.0F, -25.0F).normalized();
  const QQuaternion qArmMid = QQuaternion::fromEulerAngles(-12.0F, 18.0F, 48.0F).normalized();
  const QQuaternion qArm1 = QQuaternion::fromEulerAngles(0.0F, 0.0F, -25.0F).normalized();
  armRot.values = {
      {qArm0.x(), qArm0.y(), qArm0.z(), qArm0.scalar()},
      {qArmMid.x(), qArmMid.y(), qArmMid.z(), qArmMid.scalar()},
      {qArm1.x(), qArm1.y(), qArm1.z(), qArm1.scalar()},
  };
  clip.channels.push_back(armRot);

  AnimationChannel armTrans;
  armTrans.node = 2;
  armTrans.path = "translation";
  armTrans.interpolation = "LINEAR";
  armTrans.times = {0.0F, 1.0F};
  armTrans.values = {{0.0F, 1.0F, 0.0F, 0.0F}, {0.0F, 1.0F, 0.0F, 0.0F}};
  clip.channels.push_back(armTrans);

  riggedModel->animations.push_back(std::move(clip));

  auto models = std::make_shared<SceneModels3D>();
  (*models)["rigged-bot"] = riggedModel;
  auto images = std::make_shared<RenderImages>();
  auto fonts = std::make_shared<RenderFonts>();

  schema::NativeGame3dDocument doc;
  doc.schemaVersion = 5;
  doc.engine = "native-cpp-1";
  doc.dimension = "3d";
  doc.id = "golden-skinned-pose";
  doc.title = "Golden Skinned Pose";
  doc.revision = 1;
  doc.initialSceneId = "main";

  schema::NativeGameEnvironment3D env;
  env.background = "#182434";
  env.ambient.color = "#dce6f5";
  env.ambient.intensity = 0.30;
  schema::NativeGameEnvironment3DSkyProcedural sky;
  sky.kind = "procedural";
  sky.turbidity = 2.2;
  sky.rayleigh = 1.6;
  sky.sunEntityId = "sun";
  sky.groundColor = "#2a303a";
  env.sky = sky;
  env.shadows.enabled = true;
  env.shadows.mapSize = int64_t(1024);
  env.shadows.extent = 10.0;
  schema::NativeGameEnvironment3DShadowsCascades cascades;
  cascades.count = 2;
  cascades.split = 0.5;
  cascades.maxDistance = 20.0;
  env.shadows.cascades = cascades;
  env.postProcessing.enabled = true;
  env.postProcessing.toneMapping = "agx";
  env.postProcessing.antialias = "smaa";
  env.postProcessing.exposure = 1.05;

  schema::NativeGameFixedCamera cam;
  cam.position = {1.1, 2.4, 6.2};
  cam.target = {0.25, 1.35, 0.0};
  cam.fov = 44.0;
  cam.near = 0.1;
  cam.far = 80.0;

  schema::NativeFrameEntity3D sun;
  sun.id = "sun";
  sun.transform.position = {0.0, 7.0, 5.0};
  sun.transform.rotation = quatFromEulerDeg(-35.0F, -38.0F, 0.0F);
  schema::NativeGameLight3DDirectional sunLight;
  sunLight.kind = "directional";
  sunLight.color = "#fff5e4";
  sunLight.intensity = 3.0;
  sunLight.castShadow = true;
  sun.light3d = sunLight;

  schema::NativeFrameEntity3D floor;
  floor.id = "ground";
  floor.transform.position = {0.0, -0.2, 0.0};
  schema::NativeGameVisualPrimitive floorVis;
  floorVis.kind = "primitive";
  floorVis.shape = schema::NativeGameVisualPrimitiveShape::Box;
  floorVis.size = {14.0, 0.4, 14.0};
  floorVis.castShadow = false;
  floorVis.receiveShadow = true;
  schema::NativeGameMaterial3D floorMat;
  floorMat.color = "#868c94";
  floorMat.metalness = 0.0;
  floorMat.roughness = 0.85;
  floorVis.material = floorMat;
  floor.visual = floorVis;

  schema::NativeFrameEntity3D hero;
  hero.id = "skinned-hero";
  hero.transform.position = {-0.2, 0.0, 0.0};
  schema::NativeFrameEntity3DVisualModel heroVis;
  heroVis.kind = "model";
  heroVis.assetId = "rigged-bot";
  heroVis.animation = 0;
  heroVis.animationTime = 0.35;
  heroVis.animationLoop = false;
  heroVis.castShadow = true;
  heroVis.receiveShadow = true;
  hero.visual = heroVis;

  schema::NativeFrame3D frame;
  frame.dimension = "3d";
  frame.tick = 21;
  frame.generation = 1;
  frame.sceneId = "main";
  frame.environment = env;
  frame.camera = cam;
  frame.entities = {sun, floor, hero};

  Scene3D scene3d;
  RenderReport report;
  QImage image = renderOffscreenTarget(
      rhi, kGoldenWidth, kGoldenHeight, [&](QRhiCommandBuffer *cb, QRhiRenderTarget *target) {
        report = scene3d.renderTyped(rhi, cb, target, doc, frame, models, images, fonts);
      });

  require(report.extras.at("gpuSkinning").raw == "true",
          "scene3d_skinned_pose: expected GPU skinning active");
  require(std::stoull(report.extras.at("skinnedDraws").raw) >= 1,
          "scene3d_skinned_pose: expected >= 1 GPU-skinned draw");
  require(std::stoull(report.extras.at("skinnedSkeletons").raw) == 1,
          "scene3d_skinned_pose: expected 1 skinned skeleton");
  require(std::stoull(report.extras.at("dynamicMeshAllocations").raw) == 0,
          "scene3d_skinned_pose: expected 0 CPU dynamic mesh fallbacks");
  require(std::stoull(report.extras.at("shadowDrawCalls").raw) >= 1,
          "scene3d_skinned_pose: expected skinned shadow draw calls");

  return {"scene3d_skinned_pose", std::move(image), std::move(report)};
}

// Procedural RGBA decal texture (concentric emblem + crosshair, soft alpha border).
QImage makeDecalTexture() {
  constexpr int kSize = 64;
  QImage img(kSize, kSize, QImage::Format_RGBA8888);
  img.fill(Qt::transparent);
  const float center = (kSize - 1) * 0.5F;
  for (int y = 0; y < kSize; ++y) {
    uchar *row = img.scanLine(y);
    for (int x = 0; x < kSize; ++x) {
      const float dx = (static_cast<float>(x) - center) / center;
      const float dy = (static_cast<float>(y) - center) / center;
      const float r = std::sqrt(dx * dx + dy * dy);
      if (r > 0.94F) {
        continue;
      }
      const bool outerRing = r >= 0.72F && r <= 0.90F;
      const bool innerDisk = r <= 0.34F;
      const bool cross = (std::abs(dx) < 0.08F || std::abs(dy) < 0.08F) && r <= 0.72F;
      uchar cr = 245;
      uchar cg = 196;
      uchar cb = 42;
      uchar ca = 235;
      if (outerRing) {
        cr = 235;
        cg = 58;
        cb = 46;
        ca = 255;
      } else if (innerDisk) {
        cr = 36;
        cg = 216;
        cb = 244;
        ca = 255;
      } else if (cross) {
        cr = 248;
        cg = 248;
        cb = 252;
        ca = 250;
      } else {
        cr = 34;
        cg = 42;
        cb = 56;
        ca = 210;
      }
      row[x * 4 + 0] = cr;
      row[x * 4 + 1] = cg;
      row[x * 4 + 2] = cb;
      row[x * 4 + 3] = ca;
    }
  }
  return img;
}

// Scene 3: 3D scene with projected decal on a rigid prepared model + safe-area
// HUD panel/bar overlay (pure geometric panel + bars for cross-OS determinism).
GoldenSceneResult renderScene3DecalsHud(QRhi *rhi) {
  auto receiverModel = std::make_shared<PreparedModel>();
  receiverModel->source = {{"nodes", AssetJson::array({AssetJson::object()})}};
  ModelMaterial wallMat;
  wallMat.color = {0.58F, 0.62F, 0.68F, 1.0F};
  wallMat.metallic = 0.05F;
  wallMat.roughness = 0.75F;
  wallMat.doubleSided = true;
  receiverModel->materials.push_back(wallMat);

  ModelPrimitive slab;
  slab.material = 0;
  const std::array<std::array<float, 3>, 4> corners = {{
      {-3.2F, -1.8F, 0.0F},
      {3.2F, -1.8F, 0.0F},
      {3.2F, 1.8F, 0.0F},
      {-3.2F, 1.8F, 0.0F},
  }};
  const std::array<std::array<float, 2>, 4> uvs = {{{0, 0}, {1, 0}, {1, 1}, {0, 1}}};
  for (std::size_t i = 0; i < 4; ++i) {
    ModelVertex v;
    v.position = corners[i];
    v.normal = {0.0F, 0.0F, 1.0F};
    v.uv = uvs[i];
    slab.vertices.push_back(v);
  }
  slab.indices = {0, 1, 2, 0, 2, 3};
  receiverModel->meshes = {{slab}};
  ModelNode wallNode;
  wallNode.local = identityMatrix();
  wallNode.mesh = 0;
  receiverModel->nodes = {wallNode};
  receiverModel->roots = {0};

  auto models = std::make_shared<SceneModels3D>();
  (*models)["receiver-wall"] = receiverModel;
  auto images = std::make_shared<RenderImages>();
  (*images)["decal-emblem"] = makeDecalTexture();
  auto fonts = std::make_shared<RenderFonts>();

  schema::NativeGame3dDocument doc;
  doc.schemaVersion = 5;
  doc.engine = "native-cpp-1";
  doc.dimension = "3d";
  doc.id = "golden-decals-hud";
  doc.title = "Golden Decals HUD";
  doc.revision = 1;
  doc.initialSceneId = "main";
  doc.presentation = schema::NativeGamePresentation{1.0, 256.0, 256.0};

  // Safe-area HUD overlay: top-left health/shield panel + bars, bottom-right status panel + bar.
  schema::NativeGameUiFrame uiFrame;
  uiFrame.safeArea = true;
  uiFrame.insets = schema::NativeGameUiFrameInsets{10.0, 10.0, 10.0, 10.0};

  schema::NativeGameUiTreeNodesItemPanel topPanel;
  topPanel.kind = "panel";
  topPanel.id = "hud-top-panel";
  topPanel.anchor = schema::NativeGameUiTreeNodesItemPanelAnchor{0.0, 0.0};
  topPanel.pivot = schema::NativeGameUiTreeNodesItemPanelAnchor{0.0, 0.0};
  topPanel.offset = schema::NativeGameUiTreeNodesItemPanelOffset{0.0, 0.0};
  topPanel.width = 112.0;
  topPanel.height = 36.0;
  topPanel.opacity = 0.85;
  topPanel.cornerRadius = 6.0;
  topPanel.color = "#131a26";
  uiFrame.nodes.push_back(topPanel);

  schema::NativeGameUiTreeNodesItemBar hpBar;
  hpBar.kind = "bar";
  hpBar.id = "hud-hp-bar";
  hpBar.parent = "hud-top-panel";
  hpBar.anchor = schema::NativeGameUiTreeNodesItemPanelAnchor{0.0, 0.0};
  hpBar.offset = schema::NativeGameUiTreeNodesItemPanelOffset{8.0, 8.0};
  hpBar.width = 96.0;
  hpBar.height = 8.0;
  hpBar.value = 72.0;
  hpBar.max = 100.0;
  hpBar.direction = schema::NativeGameUiTreeNodesItemBarDirection::LeftToRight;
  hpBar.color = "#32dc7a";
  hpBar.background = "#1e2e28";
  uiFrame.nodes.push_back(hpBar);

  schema::NativeGameUiTreeNodesItemBar shieldBar;
  shieldBar.kind = "bar";
  shieldBar.id = "hud-shield-bar";
  shieldBar.parent = "hud-top-panel";
  shieldBar.anchor = schema::NativeGameUiTreeNodesItemPanelAnchor{0.0, 0.0};
  shieldBar.offset = schema::NativeGameUiTreeNodesItemPanelOffset{8.0, 21.0};
  shieldBar.width = 96.0;
  shieldBar.height = 7.0;
  shieldBar.value = 45.0;
  shieldBar.max = 100.0;
  shieldBar.direction = schema::NativeGameUiTreeNodesItemBarDirection::LeftToRight;
  shieldBar.color = "#3ab8ff";
  shieldBar.background = "#1b2838";
  uiFrame.nodes.push_back(shieldBar);

  schema::NativeGameUiTreeNodesItemPanel bottomPanel;
  bottomPanel.kind = "panel";
  bottomPanel.id = "hud-bottom-panel";
  bottomPanel.anchor = schema::NativeGameUiTreeNodesItemPanelAnchor{1.0, 1.0};
  bottomPanel.pivot = schema::NativeGameUiTreeNodesItemPanelAnchor{1.0, 1.0};
  bottomPanel.offset = schema::NativeGameUiTreeNodesItemPanelOffset{0.0, 0.0};
  bottomPanel.width = 96.0;
  bottomPanel.height = 28.0;
  bottomPanel.opacity = 0.85;
  bottomPanel.cornerRadius = 6.0;
  bottomPanel.color = "#1c1824";
  uiFrame.nodes.push_back(bottomPanel);

  schema::NativeGameUiTreeNodesItemBar chargeBar;
  chargeBar.kind = "bar";
  chargeBar.id = "hud-charge-bar";
  chargeBar.parent = "hud-bottom-panel";
  chargeBar.anchor = schema::NativeGameUiTreeNodesItemPanelAnchor{0.0, 0.0};
  chargeBar.offset = schema::NativeGameUiTreeNodesItemPanelOffset{8.0, 9.0};
  chargeBar.width = 80.0;
  chargeBar.height = 10.0;
  chargeBar.value = 60.0;
  chargeBar.max = 100.0;
  chargeBar.direction = schema::NativeGameUiTreeNodesItemBarDirection::RightToLeft;
  chargeBar.color = "#ffae38";
  chargeBar.background = "#322618";
  uiFrame.nodes.push_back(chargeBar);

  schema::NativeGameEnvironment3D env;
  env.background = "#141c28";
  env.ambient.color = "#d6e2f2";
  env.ambient.intensity = 0.35;
  schema::NativeGameEnvironment3DSkyProcedural sky;
  sky.kind = "procedural";
  sky.turbidity = 2.4;
  sky.rayleigh = 1.3;
  sky.sunEntityId = "sun";
  sky.groundColor = "#202630";
  env.sky = sky;
  env.shadows.enabled = false;
  env.postProcessing.enabled = true;
  env.postProcessing.toneMapping = "agx";
  env.postProcessing.antialias = "smaa";
  env.postProcessing.exposure = 1.0;

  schema::NativeGameFixedCamera cam;
  cam.position = {0.4, 0.55, 5.4};
  cam.target = {0.0, 0.0, 0.0};
  cam.fov = 44.0;
  cam.near = 0.1;
  cam.far = 50.0;

  schema::NativeFrameEntity3D sun;
  sun.id = "sun";
  sun.transform.position = {0.0, 4.0, 6.0};
  sun.transform.rotation = quatFromEulerDeg(-22.0F, 24.0F, 0.0F);
  schema::NativeGameLight3DDirectional sunLight;
  sunLight.kind = "directional";
  sunLight.color = "#fff8ee";
  sunLight.intensity = 2.4;
  sunLight.castShadow = false;
  sun.light3d = sunLight;

  schema::NativeFrameEntity3D receiver;
  receiver.id = "receiver";
  receiver.transform.position = {0.0, 0.0, 0.0};
  schema::NativeFrameEntity3DVisualModel receiverVis;
  receiverVis.kind = "model";
  receiverVis.assetId = "receiver-wall";
  receiverVis.castShadow = false;
  receiverVis.receiveShadow = false;
  receiver.visual = receiverVis;

  schema::NativeFrameEntity3D decal;
  decal.id = "emblem-decal";
  decal.transform.position = {-0.35, 0.1, 0.0};
  decal.transform.rotation = quatFromEulerDeg(0.0F, 0.0F, 14.0F);
  schema::NativeGameDecal3D decalCfg;
  decalCfg.assetId = "decal-emblem";
  decalCfg.receiverId = "receiver";
  decalCfg.size = {2.4, 2.4, 1.0};
  decalCfg.opacity = 0.95;
  decalCfg.renderOrder = 1;
  decal.decal3d = decalCfg;

  schema::NativeFrameEntity3D accentPillar;
  accentPillar.id = "accent-pillar";
  accentPillar.transform.position = {2.15, -0.35, 0.55};
  accentPillar.transform.rotation = quatFromEulerDeg(0.0F, -20.0F, 0.0F);
  schema::NativeGameVisualPrimitive pillarVis;
  pillarVis.kind = "primitive";
  pillarVis.shape = schema::NativeGameVisualPrimitiveShape::Box;
  pillarVis.size = {0.85, 2.0, 0.85};
  schema::NativeGameMaterial3D pillarMat;
  pillarMat.color = "#d66838";
  pillarMat.metalness = 0.2;
  pillarMat.roughness = 0.55;
  pillarVis.material = pillarMat;
  accentPillar.visual = pillarVis;

  schema::NativeFrame3D frame;
  frame.dimension = "3d";
  frame.tick = 5;
  frame.generation = 1;
  frame.sceneId = "main";
  frame.environment = env;
  frame.camera = cam;
  frame.ui = uiFrame;
  frame.entities = {sun, receiver, decal, accentPillar};
  frame.authoredOrder = {{"sun", 0}, {"receiver", 1}, {"emblem-decal", 2}, {"accent-pillar", 3}};

  Scene3D scene3d;
  RenderReport report;
  QImage image = renderOffscreenTarget(
      rhi, kGoldenWidth, kGoldenHeight, [&](QRhiCommandBuffer *cb, QRhiRenderTarget *target) {
        report = scene3d.renderTyped(rhi, cb, target, doc, frame, models, images, fonts);
      });

  require(report.decalsRendered == 1, "scene3d_decals_hud: expected 1 projected decal");
  require(report.entitiesRendered >= 2, "scene3d_decals_hud: expected wall + pillar rendered");

  return {"scene3d_decals_hud", std::move(image), std::move(report)};
}

// Procedural 2D textures (Premultiplied RGBA8888).
QImage make2dParallaxBg() {
  constexpr int kSize = 32;
  QImage img(kSize, kSize, QImage::Format_RGBA8888_Premultiplied);
  for (int y = 0; y < kSize; ++y) {
    for (int x = 0; x < kSize; ++x) {
      const bool grid = (x % 8 == 0) || (y % 8 == 0);
      const bool star = ((x == 5 && y == 7) || (x == 19 && y == 13) || (x == 27 && y == 25));
      if (star) {
        img.setPixelColor(x, y, QColor(210, 225, 255, 255));
      } else if (grid) {
        img.setPixelColor(x, y, QColor(52, 66, 94, 255));
      } else {
        const int grad = 30 + (y * 36) / kSize;
        img.setPixelColor(x, y, QColor(grad, grad + 12, grad + 34, 255));
      }
    }
  }
  return img;
}

QImage make2dTileAtlas() {
  // 32x16 atlas containing two 16x16 tiles:
  // tile 0 (left): stone brick block; tile 1 (right): metallic grate block.
  QImage img(32, 16, QImage::Format_RGBA8888_Premultiplied);
  for (int y = 0; y < 16; ++y) {
    for (int x = 0; x < 16; ++x) {
      const bool mortar = (y == 0 || y == 8) || ((y < 8 ? x == 0 : x == 8));
      const QColor brick = mortar ? QColor(72, 76, 86, 255) : QColor(170, 164, 156, 255);
      img.setPixelColor(x, y, brick);

      const bool border = (x == 0 || x == 15 || y == 0 || y == 15);
      const bool diag = ((x + y) % 4 == 0);
      const QColor grate = border
                               ? QColor(90, 108, 128, 255)
                               : (diag ? QColor(140, 168, 198, 255) : QColor(190, 206, 224, 255));
      img.setPixelColor(16 + x, y, grate);
    }
  }
  return img;
}

QImage make2dSpriteAtlas() {
  // 32x16 atlas containing two 16x16 sprites:
  // frame 0 (left): beveled diamond gem; frame 1 (right): soft circular glow orb.
  QImage img(32, 16, QImage::Format_RGBA8888_Premultiplied);
  img.fill(Qt::transparent);
  for (int y = 0; y < 16; ++y) {
    for (int x = 0; x < 16; ++x) {
      // Frame 0: crisp diamond with bright core
      const float dx = std::abs(static_cast<float>(x) - 7.5F) / 7.5F;
      const float dy = std::abs(static_cast<float>(y) - 7.5F) / 7.5F;
      const float manhattan = dx + dy;
      if (manhattan <= 0.95F) {
        const bool highlight = manhattan < 0.45F;
        const int v = highlight ? 250 : 190;
        img.setPixelColor(x, y, QColor(v, v, v, 255));
      }

      // Frame 1: radial orb
      const float ox = (static_cast<float>(x) - 7.5F) / 7.5F;
      const float oy = (static_cast<float>(y) - 7.5F) / 7.5F;
      const float r = std::sqrt(ox * ox + oy * oy);
      if (r <= 0.95F) {
        const float falloff = std::clamp(1.0F - r / 0.95F, 0.0F, 1.0F);
        const int alpha = static_cast<int>(std::round(falloff * falloff * 255.0F));
        const int c = static_cast<int>(std::round(falloff * 255.0F));
        img.setPixelColor(16 + x, y, QColor(c, c, c, alpha));
      }
    }
  }
  return img;
}

// Scene 4: 2D scene with batched sprites, tilemap, parallax background, and
// colored 2D point lights.
GoldenSceneResult renderScene4Scene2dBatchedLights(QRhi *rhi) {
  auto images = std::make_shared<RenderImages>();
  (*images)["bg"] = make2dParallaxBg();
  (*images)["tiles"] = make2dTileAtlas();
  (*images)["sprites"] = make2dSpriteAtlas();

  schema::NativeGame2dDocument doc;
  doc.schemaVersion = 5;
  doc.engine = "native-cpp-1";
  doc.dimension = "2d";
  doc.id = "golden-scene2d-lights";
  doc.title = "Golden Scene2D Lights";
  doc.initialSceneId = "main";
  doc.camera2d = schema::NativeGame2dEntityCamera2d{.zoom = 1.0, .width = 16.0, .height = 16.0};

  auto addAsset = [&](const char *id, schema::NativeGame2dAssetSampling sampling) {
    schema::NativeGame2dAsset a;
    a.id = id;
    a.kind = schema::NativeGameAssetKind::Image;
    a.sampling = sampling;
    doc.assets.push_back(std::move(a));
  };
  addAsset("bg", schema::NativeGame2dAssetSampling::Linear);
  addAsset("tiles", schema::NativeGame2dAssetSampling::Nearest);
  addAsset("sprites", schema::NativeGame2dAssetSampling::Nearest);

  schema::NativeGame2dSceneBackgroundsItem bg;
  bg.id = "parallax-sky";
  bg.assetId = "bg";
  bg.width = 6.0;
  bg.height = 6.0;
  bg.layer = -100;
  bg.parallax = {.x = 0.4, .y = 0.25};
  bg.scrollRate = {.x = 0.0, .y = 0.0};
  bg.mode = schema::NativeGame2dSceneBackgroundsItemMode::Repeat;
  doc.backgrounds.push_back(bg);

  schema::NativeGame2dSceneLighting lighting;
  lighting.ambient = {.color = "#3b4a68", .intensity = 0.30};
  // Two static colored point lights (warm amber left + cool cyan right).
  lighting.points.push_back(
      {.x = -4.2, .y = 1.5, .color = "#ff8c2e", .intensity = 1.85, .radius = 7.5, .falloff = 1.4});
  lighting.points.push_back(
      {.x = 4.2, .y = 1.8, .color = "#30d8ff", .intensity = 1.85, .radius = 7.5, .falloff = 1.4});
  doc.lighting = lighting;

  schema::NativeGame2dScene mainScene;
  mainScene.id = "main";
  doc.scenes.push_back(mainScene);

  schema::NativeFrame2D frame;
  frame.tick = 12;
  frame.sceneId = "main";
  frame.camera =
      schema::NativeFrame2DCamera{.zoom = 1.0, .width = 16.0, .height = 16.0, .x = 0.75, .y = 0.25};

  // Tilemap floor and side platforms on layer 0.
  schema::NativeFrameEntity2D tilemapEntity;
  tilemapEntity.id = "terrain-tiles";
  schema::NativeGame2dEntityTilemap tilemap;
  tilemap.assetId = "tiles";
  tilemap.layer = 0;
  for (int col = -4; col <= 4; ++col) {
    tilemap.tiles.push_back({.x = col * 2.0,
                             .y = -5.5,
                             .width = 2.0,
                             .height = 2.0,
                             .frame = schema::NativeGame2dEntitySpriteFrame{
                                 .x = (col % 2 == 0) ? 0 : 16, .y = 0, .width = 16, .height = 16}});
  }
  for (int col : {-3, -2, 2, 3}) {
    tilemap.tiles.push_back({.x = col * 2.0,
                             .y = -1.2,
                             .width = 2.0,
                             .height = 1.6,
                             .frame = schema::NativeGame2dEntitySpriteFrame{
                                 .x = 16, .y = 0, .width = 16, .height = 16}});
  }
  tilemapEntity.tilemap = tilemap;
  frame.entities.push_back(std::move(tilemapEntity));

  // 12 batched sprites sharing the "sprites" atlas on layer 1.
  const std::array<const char *, 4> palette = {"#f4e8c8", "#ff7c5c", "#74e498", "#88c4ff"};
  for (int i = 0; i < 12; ++i) {
    schema::NativeFrameEntity2D e;
    e.id = "gem_" + std::to_string(i);
    const int col = i % 4;
    const int row = i / 4;
    e.transform = {
        .x = -4.5 + col * 3.0 + (row % 2 == 1 ? 0.6 : 0.0),
        .y = -2.8 + row * 3.2,
        .rotation = (i % 3) * 0.2,
        .scaleX = 1.0,
        .scaleY = 1.0,
    };
    schema::NativeGame2dEntitySprite sp;
    sp.assetId = "sprites";
    sp.width = 1.75;
    sp.height = 1.75;
    sp.layer = 1;
    sp.tint = palette[static_cast<std::size_t>(i % 4)];
    sp.frame = schema::NativeGame2dEntitySpriteFrame{.x = 0, .y = 0, .width = 16, .height = 16};
    e.sprite = sp;
    frame.entities.push_back(std::move(e));
  }

  // Central entity with a dynamic magenta point light + additive glow orb on layer 2.
  schema::NativeFrameEntity2D beacon;
  beacon.id = "center-orb";
  beacon.transform = {.x = 0.75, .y = 1.2, .rotation = 0.0, .scaleX = 1.0, .scaleY = 1.0};
  schema::NativeGame2dEntitySprite orbSprite;
  orbSprite.assetId = "sprites";
  orbSprite.width = 4.2;
  orbSprite.height = 4.2;
  orbSprite.layer = 2;
  orbSprite.tint = "#ff44cc";
  orbSprite.blend = schema::NativeGame2dEntitySpriteBlend::Additive;
  orbSprite.unlit = true;
  orbSprite.frame =
      schema::NativeGame2dEntitySpriteFrame{.x = 16, .y = 0, .width = 16, .height = 16};
  beacon.sprite = orbSprite;
  beacon.light2d = schema::NativeGame2dEntityLight2d{
      .color = "#ff38b8", .intensity = 2.0, .radius = 7.0, .falloff = 1.3};
  frame.entities.push_back(std::move(beacon));

  Scene2D scene2d;
  RenderReport report;
  QImage image = renderOffscreenTarget(
      rhi, kGoldenWidth, kGoldenHeight, [&](QRhiCommandBuffer *cb, QRhiRenderTarget *target) {
        report = scene2d.renderTyped(rhi, cb, target, doc, frame, images);
      });

  require(report.dimension == "2d", "scene2d_batched_lights: expected 2d report");
  require(report.entitiesRendered == 14,
          "scene2d_batched_lights: expected 1 tilemap + 12 gems + 1 orb = 14 entities");
  require(std::stoull(report.extras.at("pointLights").raw) == 3,
          "scene2d_batched_lights: expected 3 colored 2D point lights");

  return {"scene2d_batched_lights", std::move(image), std::move(report)};
}

CliOptions parseCli(int argc, char **argv) {
  CliOptions opts;
#ifdef GAME_GOLDEN_DIR
  opts.goldenDir = std::filesystem::path(GAME_GOLDEN_DIR);
#else
  opts.goldenDir = std::filesystem::current_path() / "tests" / "golden";
#endif
  const QString envDiag = qEnvironmentVariable("NODETOOL_GOLDEN_DIAGNOSTICS_DIR");
  if (!envDiag.isEmpty()) {
    opts.diagnosticsDir = std::filesystem::path(envDiag.toStdString());
  } else {
    opts.diagnosticsDir =
        std::filesystem::path((QDir::tempPath() + "/native-game-golden-diagnostics").toStdString());
  }

  for (int i = 1; i < argc; ++i) {
    const std::string_view arg(argv[i]);
    if (arg == "--update-golden") {
      opts.updateGolden = true;
    } else if (arg == "--golden-dir" && i + 1 < argc) {
      opts.goldenDir = std::filesystem::path(argv[++i]);
    } else if (arg == "--diagnostics-dir" && i + 1 < argc) {
      opts.diagnosticsDir = std::filesystem::path(argv[++i]);
    } else if (arg == "--min-ssim" && i + 1 < argc) {
      opts.minSsimOverride = std::stod(argv[++i]);
    } else if (arg == "--help" || arg == "-h") {
      std::cout << "Usage: game-golden-image-tests [--update-golden] [--golden-dir <dir>] "
                   "[--diagnostics-dir <dir>] [--min-ssim <val>]\n";
      std::exit(0);
    } else {
      throw std::runtime_error("Unknown CLI argument: " + std::string(arg));
    }
  }
  return opts;
}

} // namespace

int main(int argc, char **argv) {
  QGuiApplication app(argc, argv);
  initializeGoldenResources();

  try {
    const CliOptions opts = parseCli(argc, argv);
    runSsimSelfTest();

    OffscreenRhi offscreen = createOffscreenRhi();
    std::cout << "[golden] QRhi backend=" << offscreen.backendName << " ("
              << offscreen.rhi->driverInfo().deviceName.toStdString() << ")\n";

    std::vector<GoldenSceneResult> scenes;
    scenes.reserve(4);
    scenes.push_back(renderScene1PbrShadows(offscreen.rhi.get()));
    scenes.push_back(renderScene2SkinnedPose(offscreen.rhi.get()));
    scenes.push_back(renderScene3DecalsHud(offscreen.rhi.get()));
    scenes.push_back(renderScene4Scene2dBatchedLights(offscreen.rhi.get()));

    if (opts.updateGolden) {
      std::filesystem::create_directories(opts.goldenDir);
      for (const auto &scene : scenes) {
        const auto outPath = opts.goldenDir / (scene.name + ".png");
        require(scene.image.save(QString::fromStdString(outPath.string()), "PNG"),
                "Failed to save golden PNG: " + outPath.string());
        const auto fileSize = std::filesystem::file_size(outPath);
        std::cout << "[update-golden] wrote " << outPath.string() << " (" << scene.image.width()
                  << "x" << scene.image.height() << ", " << fileSize << " bytes)\n";
      }
      return 0;
    }

    const double requiredSsim = opts.minSsimOverride.value_or(
        offscreen.isReferenceBackend ? kSameBackendMinSsim : kCrossBackendMinSsim);
    int failures = 0;

    for (const auto &scene : scenes) {
      const auto goldenPath = opts.goldenDir / (scene.name + ".png");
      if (!std::filesystem::exists(goldenPath)) {
        std::cerr << "[FAIL] " << scene.name << ": missing golden PNG at " << goldenPath.string()
                  << " (run with --update-golden to generate)\n";
        ++failures;
        continue;
      }

      QImage golden(QString::fromStdString(goldenPath.string()));
      if (golden.isNull()) {
        std::cerr << "[FAIL] " << scene.name << ": failed to decode golden PNG at "
                  << goldenPath.string() << '\n';
        ++failures;
        continue;
      }

      if (golden.size() != scene.image.size()) {
        std::filesystem::create_directories(opts.diagnosticsDir);
        const auto actualPath = opts.diagnosticsDir / (scene.name + ".actual.png");
        (void)scene.image.save(QString::fromStdString(actualPath.string()), "PNG");
        std::cerr << "[FAIL] " << scene.name
                  << ": dimension mismatch actual=" << scene.image.width() << "x"
                  << scene.image.height() << " golden=" << golden.width() << "x" << golden.height()
                  << " (saved " << actualPath.string() << ")\n";
        ++failures;
        continue;
      }

      const ImageMetrics metrics = compareImages(scene.image, golden);
      const bool passed = metrics.ssim >= requiredSsim;
      std::ostringstream line;
      line << std::fixed << std::setprecision(6) << (passed ? "[PASS] " : "[FAIL] ") << scene.name
           << ": SSIM=" << metrics.ssim << " (min=" << std::setprecision(3) << requiredSsim
           << ") RMSE=" << std::setprecision(3) << metrics.rmse << " maxDiff=" << metrics.maxDiff
           << " (" << scene.image.width() << "x" << scene.image.height()
           << ", backend=" << offscreen.backendName << ")";

      if (passed) {
        std::cout << line.str() << '\n';
      } else {
        std::filesystem::create_directories(opts.diagnosticsDir);
        const auto actualPath = opts.diagnosticsDir / (scene.name + ".actual.png");
        const auto diffPath = opts.diagnosticsDir / (scene.name + ".diff.png");
        (void)scene.image.save(QString::fromStdString(actualPath.string()), "PNG");
        (void)buildDiffImage(scene.image, golden)
            .save(QString::fromStdString(diffPath.string()), "PNG");
        std::cerr << line.str() << " -> saved actual=" << actualPath.string()
                  << " diff=" << diffPath.string() << '\n';
        ++failures;
      }
    }

    if (failures > 0) {
      std::cerr << "[golden] " << failures << " of " << scenes.size()
                << " golden image comparison(s) failed.\n";
      return 1;
    }

    std::cout << "[golden] All " << scenes.size() << " golden PNG comparisons passed.\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << "[golden] Fatal error: " << error.what() << '\n';
    return 1;
  }
}
