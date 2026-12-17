#pragma once
#include "NativeGameTypes.h"
#include "core/Error.h"
#include "core/RuntimeTypes.h"
#include <QSize>
#include <cstddef>
#include <cstdint>
#include <memory>
class QRhi;
class QRhiCommandBuffer;
class QRhiTexture;
namespace nodetool::game {
// Thread affinity: Qt RHI render thread only.
// Explicit environment path only. Input is linear RGBA16F; output is display RGBA8.
// Shaders, samplers, SMAA lookups, fullscreen geometry and pipelines live as long
// as the QRhi. Render targets and their bindings follow the target plan, which is
// keyed by render size and the active bloom and vignette effects.
class PostFX3D {
public:
  static constexpr std::size_t MaxTargetBytes = 512ULL * 1024 * 1024;
  static constexpr int BloomMips = 5;
  PostFX3D();
  ~PostFX3D();
  PostFX3D(const PostFX3D &) = delete;
  PostFX3D &operator=(const PostFX3D &) = delete;
  // Bytes of every texture renderTyped needs for this size and environment,
  // including the SMAA lookup textures, from the same plan it allocates. Call it
  // before recording a frame to admit or reject the PostFX budget. Without a
  // QRhi the SMAA edge target is counted in its RGBA16F fallback format, so the
  // result is an upper bound of the allocation on any backend.
  [[nodiscard]] static std::uint64_t
  requiredTargetBytes(QSize size, const schema::NativeGameEnvironment3D &environment,
                      const QRhi *rhi = nullptr);
  QRhiTexture *renderTyped(QRhi *rhi, QRhiCommandBuffer *cb,
                           QRhiTexture *hdrInput, QSize size,
                           const schema::NativeGameEnvironment3D &environment);
  void reset();
  [[nodiscard]] PostFXReport3D reportTyped() const;
  // Draws recorded by the last renderTyped call.
  [[nodiscard]] int completedPasses() const;
  // Bytes allocated for the last renderTyped call, including SMAA lookups.
  [[nodiscard]] std::size_t targetBytes() const;
private:
  struct State;
  std::unique_ptr<State> state_;
};
} // namespace nodetool::game
