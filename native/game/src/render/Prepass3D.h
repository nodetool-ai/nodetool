#pragma once
#include "render/Scene3DPassTypes.h"
#include <QRect>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>

namespace nodetool::game {

// Thread affinity: Qt RHI render thread only.
// Opt-in R32_UINT entity-ID + D32F depth prepass with GPU pixel readback for
// exact viewport picking without CPU raycasts, or a D32F-only depth prepass
// for GTAO (PrepassInput3D::writeEntityIds = false).
class Prepass3D {
public:
  Prepass3D();
  ~Prepass3D();
  Prepass3D(const Prepass3D &) = delete;
  Prepass3D &operator=(const Prepass3D &) = delete;

  void reset();
  void invalidateBindings();

  PrepassOutput3D execute(const PrepassInput3D &input,
                          QRhiResourceUpdateBatch *&updates);

  // Reads the 1-based entity index at top-left viewport coordinates
  // (pixelX, pixelY) from the completed GPU readback buffer (0 = background).
  [[nodiscard]] std::uint32_t readEntityIndex(int pixelX, int pixelY) const;

  // Resolves the entity ID at top-left viewport coordinates (pixelX, pixelY).
  // Returns std::nullopt for background (0), out-of-bounds, or no readback.
  [[nodiscard]] std::optional<std::string> pickEntityId(int pixelX,
                                                        int pixelY) const;

  // Readback of the single entity-ID texel at top-left viewport coordinates
  // (pixelX, pixelY), flipped for Y-up framebuffers. The completed result
  // holds one std::uint32_t at offset 0. Returns std::nullopt when no ID
  // texture exists or the point lies outside it.
  [[nodiscard]] std::optional<QRhiReadbackDescription>
  pointReadback(int pixelX, int pixelY, bool yUpInFramebuffer) const;

  [[nodiscard]] QRhiTexture *entityIdTexture() const;
  [[nodiscard]] QRhiTexture *depthTexture() const;
  [[nodiscard]] bool hasReadbackData() const;
  [[nodiscard]] std::size_t pipelineCount() const;

private:
  struct State;
  std::unique_ptr<State> state_;
};

} // namespace nodetool::game
