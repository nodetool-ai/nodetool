#pragma once
#include "render/Scene3DPassTypes.h"
#include <QSize>
#include <cstddef>
#include <memory>

namespace nodetool::game {

// Thread affinity: Qt RHI render thread only.
// Multi-backend Ground-Truth Ambient Occlusion (GTAO) pass: horizon-based
// screen-space occlusion from depth + 5x5 bilateral depth-aware denoise into
// a bounded R8 (or RGBA8 fallback) ambient occlusion texture.
class GtaoPass3D {
public:
  static constexpr int kMaxTargetDimension = 2048;
  static constexpr std::size_t kMaxTargetBytes = 16ULL * 1024ULL * 1024ULL;

  GtaoPass3D();
  ~GtaoPass3D();
  GtaoPass3D(const GtaoPass3D &) = delete;
  GtaoPass3D &operator=(const GtaoPass3D &) = delete;

  void reset();
  void invalidateBindings();

  GtaoPassOutput3D execute(const GtaoPassInput3D &input,
                           QRhiResourceUpdateBatch *&updates);

  [[nodiscard]] QRhiTexture *aoTexture() const;
  [[nodiscard]] QRhiTexture *rawAoTexture() const;
  [[nodiscard]] QSize targetSize() const;
  [[nodiscard]] std::size_t textureBytes() const;
  [[nodiscard]] std::size_t pipelineCount() const;

private:
  struct State;
  std::unique_ptr<State> state_;
};

} // namespace nodetool::game
