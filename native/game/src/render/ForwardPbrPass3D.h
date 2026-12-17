#pragma once
#include "render/Scene3DPassTypes.h"
#include <QSize>
#include <cstddef>
#include <memory>
#include <vector>

namespace nodetool::game {

// Thread affinity: Qt RHI render thread only.
// Owns linear HDR color, linear depth, and depth render targets along with
// opaque, decal, and transparent PBR shader resource bindings and pipelines.
class ForwardPbrPass3D {
public:
  ForwardPbrPass3D();
  ~ForwardPbrPass3D();
  ForwardPbrPass3D(const ForwardPbrPass3D &) = delete;
  ForwardPbrPass3D &operator=(const ForwardPbrPass3D &) = delete;

  void resize(QRhi *rhi, QSize dimensions, bool needLinearDepth = false);
  // Clears cached SRBs while keeping compatible pipelines alive. Use when
  // bound textures or buffers are replaced without changing layouts/formats.
  void invalidateBindings();
  void invalidatePipelinesAndBindings();
  void reset();

  static MaterialUniform3D buildMaterialUniform(const ModelMaterial &source,
                                                const QMatrix4x4 &model,
                                                bool receiveShadow);
  static ModelMaterial
  buildPrimitiveMaterial(const schema::NativeGameVisualPrimitive &visual);
  static void packLights(
      SceneUniform3D &scene,
      const std::vector<const schema::NativeFrameEntity3D *> &orderedEntities,
      const DecalTransforms3D &worldTransforms);

  ForwardPbrPassOutput3D execute(const ForwardPbrPassInput3D &input,
                                 QRhiResourceUpdateBatch *&updates);

  [[nodiscard]] QRhiTexture *hdrTexture() const;
  [[nodiscard]] QRhiTexture *linearDepthTexture() const;
  [[nodiscard]] QRhiTexture *depthTexture() const;
  [[nodiscard]] QRhiRenderPassDescriptor *hdrPassDescriptor() const;
  [[nodiscard]] QRhiRenderPassDescriptor *transparentPassDescriptor() const;
  [[nodiscard]] bool linearDepthActive() const;
  [[nodiscard]] std::size_t pipelineCount() const;

private:
  struct State;
  std::unique_ptr<State> state_;
};

} // namespace nodetool::game
