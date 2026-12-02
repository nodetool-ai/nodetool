#pragma once
#include "render/Scene3DPassTypes.h"
#include <cstddef>
#include <memory>

namespace nodetool::game {

// Thread affinity: Qt RHI render thread only.
// Owns directional CSM and local point-light shadow depth arrays, render
// targets, shadow uniform pass buffer, bindings, and graphics pipelines.
class ShadowPass3D {
public:
  ShadowPass3D();
  ~ShadowPass3D();
  ShadowPass3D(const ShadowPass3D &) = delete;
  ShadowPass3D &operator=(const ShadowPass3D &) = delete;

  void initialize(QRhi *rhi);
  void reset();
  void invalidateBindings();

  // Computes shadow cascade and point-cube transforms, resizes shadow texture
  // arrays as needed, uploads shadow pass matrices, and populates SceneUniform.
  // Returns true when directionalDepth or pointDepth textures were recreated.
  bool plan(const ShadowPassPlanInput3D &input, SceneUniform3D &scene);

  ShadowPassStats3D execute(const ShadowPassExecuteInput3D &input,
                            QRhiResourceUpdateBatch *&updates);

  [[nodiscard]] QRhiTexture *directionalDepthTexture() const;
  [[nodiscard]] QRhiTexture *pointDepthTexture() const;
  [[nodiscard]] std::size_t shadowLayerCount() const;
  [[nodiscard]] std::size_t pipelineCount() const;
  [[nodiscard]] std::size_t textureBytes() const;

private:
  struct State;
  std::unique_ptr<State> state_;
};

} // namespace nodetool::game
