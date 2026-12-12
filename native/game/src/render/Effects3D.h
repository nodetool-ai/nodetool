#pragma once
#include "NativeGameTypes.h"
#include "core/Error.h"
#include <QMatrix4x4>
#include <QSize>
#include <QVector3D>
#include <QVector4D>
#include <memory>
#include <rhi/qrhi.h>
#include <span>
#include <string>
#include <vector>
namespace nodetool::game {
struct ParticleCamera3D {
  QMatrix4x4 viewProjection, view;
  QVector3D right, up, position;
  QSize pixelSize;
  QRhiTexture *linearDepth = nullptr;
  QRhiSampler *depthSampler = nullptr;
  QVector4D fogColor, fogSettings;
  std::vector<float> transparentDepths;
};
struct ParticleBatch3D {
  int first = 0, count = 0;
  float depth = 0;
  bool additive = false;
  std::string id;
};
struct MeshParticleVertex3D {
  float x, y, z, nx, ny, nz, r, g, b, a;
};
struct MeshParticleBatch3D {
  std::vector<MeshParticleVertex3D> vertices;
  float depth = 0;
  bool additive = false, unlit = false;
  std::string id;
};
struct ParticleVertex3D {
  float x, y, z, u, v, r, g, b, a, softness;
};
// Thread affinity: Qt RHI render thread only (geometry-only calls may run on
// any single thread that owns the instance).
class Effects3D {
public:
  Effects3D();
  ~Effects3D();
  void prepareGeometryTyped(
      std::span<const schema::NativeGameParticleSample> particles,
      const ParticleCamera3D &camera);
  void prepareGeometryTyped(const schema::NativeFrame3D &frame,
                            const ParticleCamera3D &camera);
  void prepareTyped(QRhi *rhi, QRhiResourceUpdateBatch *updates,
                    QRhiRenderPassDescriptor *pass,
                    std::span<const schema::NativeGameParticleSample> particles,
                    const ParticleCamera3D &camera);
  void prepareTyped(QRhi *rhi, QRhiResourceUpdateBatch *updates,
                    QRhiRenderPassDescriptor *pass,
                    const schema::NativeFrame3D &frame,
                    const ParticleCamera3D &camera);
  const std::vector<ParticleBatch3D> &batches() const;
  const std::vector<MeshParticleBatch3D> &meshBatches() const;
  const std::vector<ParticleVertex3D> &quadVertices() const;
  void drawBatch(QRhiCommandBuffer *commands, std::size_t index) const;
  // Draws a contiguous range of quad vertices sharing one blend mode (lets a
  // pass coalesce adjacent same-blend runs without altering batches()).
  void drawBatchRange(QRhiCommandBuffer *commands, int firstVertex,
                      int vertexCount, bool additive) const;
  std::size_t vertexBytes() const;
  // True when any active quad particle has softness > 0 (fast pre-check before
  // allocating ForwardPbrPass3D's R32F linear-depth attachment).
  static bool particlesRequireLinearDepth(
      std::span<const schema::NativeGameParticleSample> particles) noexcept;
  // True when the last prepared geometry has a quad particle with softness
  // above zero, the only case in which the particle shader samples the scene
  // linear depth.
  bool requiresLinearDepth() const;

private:
  struct State;
  std::unique_ptr<State> state_;
};
} // namespace nodetool::game
