#pragma once
#include "NativeGameTypes.h"
#include "core/Error.h"
#include "core/RuntimeTypes.h"
#include <QColor>
#include <QMatrix4x4>
#include <QSize>
#include <QVector3D>
#include <cstddef>
#include <memory>
class QRhi;
class QRhiCommandBuffer;
class QRhiTexture;
class QRhiSampler;
class QRhiRenderPassDescriptor;
class QRhiResourceUpdateBatch;
namespace nodetool::game {
struct SkyCamera3D {
  QMatrix4x4 inverseViewProjection;
  QVector3D cameraPosition;
  QSize pixelSize;
  float far = 10000;
};
QVector3D proceduralSkyRadiance3DTyped(
    const schema::NativeGameEnvironment3DSkyProcedural &sky,
    QVector3D sunDirection, QVector3D direction);
// Thread affinity: Qt RHI render thread only.
class Sky3D {
public:
  static constexpr int MaxMip = 8;
  static constexpr int GgxSamples = 256;
  Sky3D();
  ~Sky3D();
  void prepareTyped(QRhi *rhi, QRhiCommandBuffer *commands,
                    const schema::NativeGameEnvironment3D &environment,
                    QVector3D sunDirection);
  void prepareBackground(QRhiResourceUpdateBatch *updates,
                         QRhiRenderPassDescriptor *pass,
                         const SkyCamera3D &camera,
                         int colorAttachmentCount = 2);
  void drawBackground(QRhiCommandBuffer *commands);
  // After prepareTyped. False when drawBackground() would write exactly the
  // RGBA16F color that a pass cleared to `clearColor` already holds: a color
  // (non-procedural) background whose half-float channels equal the clear
  // value's, with opaque alpha. The draw also writes `far` into the linear
  // depth attachment, which a clear does not, so a caller may skip the draw
  // only when nothing reads linear depth at background pixels.
  bool backgroundDrawChangesColor(const QColor &clearColor) const;
  QRhiTexture *cubeTexture() const;
  QRhiTexture *environmentTexture() const;
  QRhiSampler *sampler() const;
  float intensity() const;
  std::size_t builds() const;
  std::size_t textureBytes() const;
  bool enabled() const;
  void reset();
  SkyReport3D reportTyped() const;

private:
  struct State;
  std::unique_ptr<State> state_;
};
} // namespace nodetool::game
