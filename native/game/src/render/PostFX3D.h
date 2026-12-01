#pragma once
#include "NativeGameTypes.h"
#include "core/Error.h"
#include "core/RuntimeTypes.h"
#include <QSize>
#include <cstddef>
#include <memory>
class QRhi;
class QRhiCommandBuffer;
class QRhiTexture;
namespace nodetool::game {
// Thread affinity: Qt RHI render thread only.
// Explicit environment path only. Input is linear RGBA16F; output is display RGBA8.
class PostFX3D {
public:
  static constexpr std::size_t MaxTargetBytes = 512ULL * 1024 * 1024;
  static constexpr int BloomMips = 5;
  PostFX3D();
  ~PostFX3D();
  PostFX3D(const PostFX3D &) = delete;
  PostFX3D &operator=(const PostFX3D &) = delete;
  QRhiTexture *renderTyped(QRhi *rhi, QRhiCommandBuffer *cb,
                           QRhiTexture *hdrInput, QSize size,
                           const schema::NativeGameEnvironment3D &environment);
  void reset();
  [[nodiscard]] PostFXReport3D reportTyped() const;
  [[nodiscard]] int completedPasses() const;
  [[nodiscard]] std::size_t targetBytes() const;
private:
  struct State;
  std::unique_ptr<State> state_;
};
} // namespace nodetool::game
