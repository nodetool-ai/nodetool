#pragma once
#include "NativeGameTypes.h"
#include "assets/PreparedAssets.h"
#include "core/Error.h"
#include "core/RuntimeTypes.h"
#include "render/Hud3D.h"
#include "render/Scene2D.h"
#include <QSize>
#include <map>
#include <memory>
#include <optional>
#include <rhi/qrhi.h>
#include <string>

namespace nodetool::game {
using SceneModels3D =
    std::map<std::string, std::shared_ptr<const PreparedModel>>;
// Thread affinity: Qt RHI render thread only.
// Opt-in linear-HDR scene renderer coordinating ShadowPass3D, Prepass3D,
// ForwardPbrPass3D, Sky3D, Decals3D, Effects3D, PostFX3D, and HUD blitting.
// Simulation supplies committed world poses; all GPU caches and presentation
// targets live on the Qt render thread.
class Scene3D {
public:
  Scene3D();
  ~Scene3D();
  Scene3D(const Scene3D &) = delete;
  Scene3D &operator=(const Scene3D &) = delete;

  RenderReport renderTyped(QRhi *rhi, QRhiCommandBuffer *cb,
                           QRhiRenderTarget *output,
                           const schema::NativeGame3dDocument &document,
                           const schema::NativeFrame3D &frame,
                           const std::shared_ptr<const SceneModels3D> &models,
                           const std::shared_ptr<const RenderImages> &images,
                           const std::shared_ptr<const RenderFonts> &fonts);

  // Opt-in R32_UINT entity-ID prepass + readback during renderTyped().
  // Disabled by default so gameplay frames pay zero extra picking overhead.
  void setEntityPickingEnabled(bool enabled);
  [[nodiscard]] bool entityPickingEnabled() const;

  // Reads the entity ID at top-left viewport coordinates (pixelX, pixelY) from
  // the most recently completed entity-ID prepass readback.
  [[nodiscard]] std::optional<std::string> pickEntityId(int pixelX,
                                                        int pixelY) const;

  // On-demand GPU entity picking at top-left viewport coordinates
  // (pixelX, pixelY). Runs an offscreen Prepass3D frame and synchronous
  // readback without executing PBR lighting or PostFX.
  [[nodiscard]] std::optional<std::string>
  pickEntity(QRhi *rhi, QSize viewportSize,
             const schema::NativeGame3dDocument &document,
             const schema::NativeFrame3D &frame,
             const std::shared_ptr<const SceneModels3D> &models,
             const std::shared_ptr<const RenderImages> &images, int pixelX,
             int pixelY);

private:
  struct State;
  std::unique_ptr<State> state_;
  bool entityPickingEnabled_ = false;
};
} // namespace nodetool::game
