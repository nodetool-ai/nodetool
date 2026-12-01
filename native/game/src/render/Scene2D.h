#pragma once
#include "NativeGameTypes.h"
#include "assets/PreparedAssets.h"
#include "core/Error.h"
#include "core/RuntimeTypes.h"
#include "render/EditorOverlayState.h"
#include <QImage>
#include <map>
#include <memory>
#include <rhi/qrhi.h>
#include <span>
#include <string>

namespace nodetool::game {
using RenderImages = std::map<std::string, QImage>;

RenderImages prepareImagesTyped(PreparedAssets &assets,
                                std::span<const schema::NativeGame2dAsset> manifest);
RenderImages prepareImagesTyped(PreparedAssets &assets,
                                std::span<const schema::NativeGameAsset> manifest);

// Thread affinity: Qt RHI render thread only.
// Owns QRhi 2D pipelines, dynamic batch buffers, samplers, and textures.
class Scene2D {
public:
  Scene2D();
  ~Scene2D();
  Scene2D(const Scene2D &) = delete;
  Scene2D &operator=(const Scene2D &) = delete;

  RenderReport renderTyped(QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *target,
                           const schema::NativeGame2dDocument &document,
                           const schema::NativeFrame2D &frame,
                           const std::shared_ptr<const RenderImages> &images);

  // Opt-in editor overlays (grid, colliders, lights, cameras, selection,
  // gizmo). Default mask == OverlayNone adds zero vertices and zero draw calls.
  void setEditorOverlay(EditorOverlayState state);
  [[nodiscard]] const EditorOverlayState &editorOverlay() const;

private:
  struct State;
  std::unique_ptr<State> state_;
  EditorOverlayState overlay_;
};
} // namespace nodetool::game
