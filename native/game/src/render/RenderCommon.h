#pragma once
#include "NativeGameTypes.h"
#include "core/Error.h"
#include <QBuffer>
#include <QByteArray>
#include <QFile>
#include <QImage>
#include <QImageReader>
#include <QMatrix4x4>
#include <QPointF>
#include <QQuaternion>
#include <QSize>
#include <QString>
#include <QVector3D>
#include <algorithm>
#include <array>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <rhi/qrhi.h>
#include <rhi/qshader.h>
#include <span>
#include <string>
#include <string_view>

namespace nodetool::game {

// ---------------------------------------------------------------------------
// R4-16: Shared QRhi shader loading & common blend state presets
// ---------------------------------------------------------------------------

inline QShader loadSceneShader(const char *path) {
  QFile file(QString::fromUtf8(path));
  if (!file.open(QIODevice::ReadOnly)) {
    throw Error("render", std::string("Scene shader unavailable: ") + path);
  }
  auto result = QShader::fromSerialized(file.readAll());
  if (!result.isValid()) {
    throw Error("render", std::string("Invalid scene shader: ") + path);
  }
  return result;
}

inline QRhiGraphicsPipeline::TargetBlend makeOpaqueTargetBlend() {
  QRhiGraphicsPipeline::TargetBlend blend;
  blend.enable = false;
  return blend;
}

inline QRhiGraphicsPipeline::TargetBlend makeAlphaTargetBlend(bool additive = false) {
  QRhiGraphicsPipeline::TargetBlend blend;
  blend.enable = true;
  blend.srcColor = QRhiGraphicsPipeline::SrcAlpha;
  blend.dstColor =
      additive ? QRhiGraphicsPipeline::One : QRhiGraphicsPipeline::OneMinusSrcAlpha;
  blend.srcAlpha = QRhiGraphicsPipeline::One;
  blend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
  return blend;
}

inline QRhiGraphicsPipeline::TargetBlend makePremultipliedTargetBlend(bool additive = false) {
  QRhiGraphicsPipeline::TargetBlend blend;
  blend.enable = true;
  blend.srcColor = QRhiGraphicsPipeline::One;
  blend.dstColor =
      additive ? QRhiGraphicsPipeline::One : QRhiGraphicsPipeline::OneMinusSrcAlpha;
  blend.srcAlpha = QRhiGraphicsPipeline::One;
  blend.dstAlpha = QRhiGraphicsPipeline::OneMinusSrcAlpha;
  return blend;
}

// ---------------------------------------------------------------------------
// R4-18: Shared bounded image decoding & deferred format conversion
// ---------------------------------------------------------------------------

inline constexpr int kMaxDecodedImageDimension = 8192;
inline constexpr qint64 kMaxDecodedImagePixels = 16'777'216;
inline constexpr std::size_t kMaxCachedImageCount = 256;
inline constexpr std::size_t kMaxCachedImagePixels = 64ULL * 1024ULL * 1024ULL;

struct BoundedImageDecodeOptions {
  int maxWidth = kMaxDecodedImageDimension;
  int maxHeight = kMaxDecodedImageDimension;
  qint64 maxPixels = kMaxDecodedImagePixels;
  bool requirePngOrJpeg = false;
  // Format_Invalid defers format conversion until a cache miss actually needs it.
  QImage::Format targetFormat = QImage::Format_Invalid;
  std::size_t currentCachedCount = 0;
  std::size_t maxCachedCount = 0;
  std::size_t currentCachedPixels = 0;
  std::size_t maxCachedPixels = 0;
  std::string_view assetId{};
  const char *budgetErrorCode = "resource_limit";
  const char *budgetErrorMessage = "Image decode budget exceeded";
  const char *cacheBudgetErrorMessage = "Image cache exceeds GPU budget";
  const char *decodeErrorMessage = "Cannot decode raster image";
};

inline QImage ensureImageFormat(const QImage &image, QImage::Format format) {
  if (format == QImage::Format_Invalid || image.format() == format) {
    return image;
  }
  return image.convertToFormat(format);
}

inline QImage decodeBoundedImage(
    std::span<const std::uint8_t> bytes, const BoundedImageDecodeOptions &options = {},
    const std::function<void(QSize)> &validateDimensions = {}) {
  // Non-owning view over `bytes` (kept alive by caller during synchronous decode).
  QByteArray encoded = QByteArray::fromRawData(reinterpret_cast<const char *>(bytes.data()),
                                               static_cast<qsizetype>(bytes.size()));
  QBuffer buffer(&encoded);
  buffer.open(QIODevice::ReadOnly);
  QImageReader reader(&buffer);
  const auto withAssetSuffix = [&](const char *base) -> std::string {
    if (options.assetId.empty()) {
      return std::string(base);
    }
    std::string out(base);
    out += ": ";
    out.append(options.assetId.data(), options.assetId.size());
    return out;
  };
  if (options.requirePngOrJpeg) {
    const auto format = reader.format();
    if (format != "png" && format != "jpeg" && format != "jpg") {
      throw Error("asset", withAssetSuffix("Native 2D images must be PNG or JPEG"));
    }
  }
  const QSize size = reader.size();
  const qint64 pixels64 = qint64(size.width()) * size.height();
  if (!size.isValid() || size.width() > options.maxWidth || size.height() > options.maxHeight ||
      pixels64 > options.maxPixels) {
    throw Error(options.budgetErrorCode, withAssetSuffix(options.budgetErrorMessage));
  }
  const auto pixels = static_cast<std::size_t>(pixels64);
  if ((options.maxCachedCount > 0 && options.currentCachedCount >= options.maxCachedCount) ||
      (options.maxCachedPixels > 0 &&
       (pixels > options.maxCachedPixels ||
        options.currentCachedPixels > options.maxCachedPixels - pixels))) {
    throw Error("resource_limit", withAssetSuffix(options.cacheBudgetErrorMessage));
  }
  if (validateDimensions) {
    validateDimensions(size);
  }
  QImage image = reader.read();
  if (image.isNull() || image.size() != size ||
      qint64(image.width()) * image.height() > options.maxPixels) {
    throw Error("asset", withAssetSuffix(options.decodeErrorMessage));
  }
  return ensureImageFormat(image, options.targetFormat);
}

inline QImage decodeBoundedImageRgba8888(std::span<const std::uint8_t> bytes,
                                         BoundedImageDecodeOptions options = {}) {
  options.targetFormat = QImage::Format_RGBA8888;
  return decodeBoundedImage(bytes, options);
}

// ---------------------------------------------------------------------------
// R4-20: Shared 2D & 3D camera math and transform utilities
// ---------------------------------------------------------------------------

inline QVector3D vec3FromArray(const std::array<double, 3> &value) noexcept {
  return {static_cast<float>(value[0]), static_cast<float>(value[1]),
          static_cast<float>(value[2])};
}

inline QMatrix4x4 transformMatrix3D(const schema::NativeGameTransform &t) {
  QMatrix4x4 m;
  m.translate(vec3FromArray(t.position));
  m.rotate(QQuaternion(static_cast<float>(t.rotation[3]), static_cast<float>(t.rotation[0]),
                       static_cast<float>(t.rotation[1]), static_cast<float>(t.rotation[2])));
  m.scale(vec3FromArray(t.scale));
  return m;
}

struct ResolvedCamera2D {
  double zoom = 1.0;
  double x = 0.0;
  double y = 0.0;
  double cameraWidth = 16.0;
  double cameraHeight = 9.0;
  double worldWidth = 16.0;
  double worldHeight = 9.0;
  double halfWidth = 8.0;
  double halfHeight = 4.5;
  double invHalfWidth = 0.125;
  double invHalfHeight = 2.0 / 9.0;

  [[nodiscard]] QPointF worldToScreen(double wx, double wy, double screenW,
                                      double screenH) const noexcept {
    const double nx = (wx - x) * invHalfWidth;
    const double ny = (wy - y) * invHalfHeight;
    return QPointF((nx * 0.5 + 0.5) * screenW, (0.5 - ny * 0.5) * screenH);
  }
};

inline ResolvedCamera2D resolveCamera2D(const schema::NativeGame2dDocument &document,
                                        const schema::NativeFrame2D &frame, double viewportWidth,
                                        double viewportHeight) noexcept {
  ResolvedCamera2D out;
  if (document.camera2d.has_value()) {
    const auto &docCam = *document.camera2d;
    if (!docCam.omittedFields_.test(0) && docCam.zoom > 0.0) {
      out.zoom = docCam.zoom;
    }
    if (!docCam.omittedFields_.test(1) && docCam.width > 0.0) {
      out.cameraWidth = docCam.width;
    }
    if (!docCam.omittedFields_.test(2) && docCam.height > 0.0) {
      out.cameraHeight = docCam.height;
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
      out.zoom = cam.zoom;
    }
    if (!cam.omittedFields_.test(1) && cam.width > 0.0) {
      out.cameraWidth = cam.width;
    }
    if (!cam.omittedFields_.test(2) && cam.height > 0.0) {
      out.cameraHeight = cam.height;
    }
    if (!cam.omittedFields_.test(3)) {
      out.x = cam.x;
    }
    if (!cam.omittedFields_.test(4)) {
      out.y = cam.y;
    }
  }
  const double viewWidth = out.cameraWidth / out.zoom;
  const double viewHeight = out.cameraHeight / out.zoom;
  // Fit the authored camera without stretching its coordinate system.
  const double aspect = viewportWidth / std::max(1.0, viewportHeight);
  out.worldWidth = std::max(viewWidth, viewHeight * aspect);
  out.worldHeight = std::max(viewHeight, viewWidth / aspect);
  out.halfWidth = out.worldWidth * 0.5;
  out.halfHeight = out.worldHeight * 0.5;
  out.invHalfWidth = 2.0 / out.worldWidth;
  out.invHalfHeight = 2.0 / out.worldHeight;
  return out;
}

inline schema::NativeGameFixedCamera
resolveCamera3D(const schema::NativeGame3dDocument &document,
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

struct PreparedCamera3D {
  schema::NativeGameFixedCamera camera;
  QVector3D eye;
  QVector3D destination;
  QVector3D up;
  float near = 0.05F;
  float far = 10000.0F;
  QMatrix4x4 view;
  QMatrix4x4 projection;
  QMatrix4x4 projectionView;
  QMatrix4x4 viewProjection;
};

inline PreparedCamera3D prepareCamera3D(const QRhi *rhi, float viewportWidth, float viewportHeight,
                                        const schema::NativeGame3dDocument &document,
                                        const schema::NativeFrame3D &frame) {
  PreparedCamera3D out;
  out.camera = resolveCamera3D(document, frame);
  out.eye = vec3FromArray(out.camera.position);
  out.destination = vec3FromArray(out.camera.target);
  out.up = out.camera.up.has_value() ? vec3FromArray(*out.camera.up) : QVector3D(0.0F, 1.0F, 0.0F);
  out.near = static_cast<float>(out.camera.near.value_or(0.05));
  out.far = static_cast<float>(out.camera.far.value_or(10000.0));
  out.view.lookAt(out.eye, out.destination, out.up);
  out.projection.perspective(static_cast<float>(out.camera.fov),
                             viewportWidth / std::max(1.0F, viewportHeight), out.near, out.far);
  out.projectionView = out.projection * out.view;
  out.viewProjection = rhi ? (rhi->clipSpaceCorrMatrix() * out.projectionView) : out.projectionView;
  return out;
}

inline PreparedCamera3D prepareCamera3D(const QRhi *rhi, QSize viewportSize,
                                        const schema::NativeGame3dDocument &document,
                                        const schema::NativeFrame3D &frame) {
  return prepareCamera3D(rhi, static_cast<float>(viewportSize.width()),
                         static_cast<float>(viewportSize.height()), document, frame);
}

inline QMatrix4x4 orthoViewProjection3D(const QRhi *rhi, const QVector3D &eye,
                                        const QVector3D &target, const QVector3D &up, float left,
                                        float right, float bottom, float top, float nearPlane,
                                        float farPlane) {
  QMatrix4x4 view;
  QMatrix4x4 projection;
  view.lookAt(eye, target, up);
  projection.ortho(left, right, bottom, top, nearPlane, farPlane);
  const QMatrix4x4 pv = projection * view;
  return rhi ? (rhi->clipSpaceCorrMatrix() * pv) : pv;
}

} // namespace nodetool::game
