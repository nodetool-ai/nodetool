#pragma once
#include "NativeGameTypes.h"
#include "assets/PreparedAssets.h"
#include "core/RuntimeTypes.h"
#include "document/Schema.h"
#include <QImage>
#include <map>
#include <memory>
#include <rhi/qrhi.h>
#include <span>
#include <string>

namespace nodetool::game {
using RenderImages = std::map<std::string, QImage>;

RenderImages prepareImagesTyped(
    PreparedAssets &assets,
    std::span<const schema::NativeGame2dAsset> manifest);
RenderImages prepareImagesTyped(
    PreparedAssets &assets,
    std::span<const schema::NativeGameAsset> manifest);

// Legacy JSON boundary wrapper (kept until Wave 3 migrates callers).
RenderImages prepareImages(PreparedAssets &assets, const Json &manifest);

// Render thread only. Owns QRhi 2D pipelines, buffers, samplers, and textures.
class Scene2D {
public:
  Scene2D();
  ~Scene2D();
  Scene2D(const Scene2D &) = delete;
  Scene2D &operator=(const Scene2D &) = delete;

  RenderReport renderTyped(QRhi *rhi, QRhiCommandBuffer *cb,
                           QRhiRenderTarget *target,
                           const schema::NativeGame2dDocument &document,
                           const schema::NativeFrame2D &frame,
                           const std::shared_ptr<const RenderImages> &images);

  // Legacy JSON boundary wrapper (kept until Wave 3 migrates callers).
  Json render(QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *target,
              const Json &document, const Json &frame,
              const std::shared_ptr<const RenderImages> &images);

private:
  struct State;
  std::unique_ptr<State> state_;
};
} // namespace nodetool::game
