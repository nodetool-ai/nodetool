#pragma once
#include "NativeGameTypes.h"
#include "core/RuntimeTypes.h"
#include "document/Schema.h"
#include <QMatrix4x4>
#include <QSize>
#include <QVector3D>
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
QVector3D proceduralSkyRadiance3D(const Json &sky, QVector3D sunDirection,
                                  QVector3D direction);
class Sky3D {
public:
  Sky3D();
  ~Sky3D();
  void prepareTyped(QRhi *rhi, QRhiCommandBuffer *commands,
                    const schema::NativeGameEnvironment3D &environment,
                    QVector3D sunDirection);
  void prepare(QRhi *rhi, QRhiCommandBuffer *commands, const Json &environment,
               QVector3D sunDirection);
  void prepareBackground(QRhiResourceUpdateBatch *updates,
                         QRhiRenderPassDescriptor *pass,
                         const SkyCamera3D &camera);
  void drawBackground(QRhiCommandBuffer *commands);
  QRhiTexture *cubeTexture() const;
  QRhiTexture *environmentTexture() const;
  QRhiSampler *sampler() const;
  float intensity() const;
  void reset();
  SkyReport3D reportTyped() const;
  Json report() const;

private:
  struct State;
  std::unique_ptr<State> state_;
};
} // namespace nodetool::game
