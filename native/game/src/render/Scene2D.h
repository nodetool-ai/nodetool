#pragma once
#include "NativeGameTypes.h"
#include "assets/PreparedAssets.h"
#include "core/Error.h"
#include "core/RuntimeTypes.h"
#include "render/EditorOverlayState.h"
#include <QImage>
#include <cstddef>
#include <cstdint>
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

// Immutable frame/document identity passed by callers (such as GameViewport)
// to allow Scene2D to reuse already-committed GPU batches and buffers when the
// snapshot, document revisions, images, output size, and overlays are unchanged.
struct Scene2DSubmissionKey {
  const void *frameIdentity = nullptr;
  std::uint64_t frameGeneration = 0;
  std::uint64_t documentContentRevision = 0;
  std::uint64_t documentRevision = 0;

  bool operator==(const Scene2DSubmissionKey &) const = default;
};

// Render-thread telemetry counters for Scene2D optimizations and verification.
struct Scene2DStats {
  std::uint64_t hudRasterizations = 0;
  std::uint64_t hudUploads = 0;
  std::uint64_t lightUboUploads = 0;
  std::uint64_t pipelineBuilds = 0;
  std::uint64_t textureUploads = 0;
  std::uint64_t srbCreates = 0;
  std::uint64_t submissionCacheHits = 0;
  std::size_t residentTextures = 0;
  std::size_t residentSrbs = 0;
  std::size_t instanceBytesPerQuad = 0;
  std::size_t lastUploadedInstanceBytes = 0;
};

// Thread affinity: Qt RHI render thread only.
// Owns QRhi 2D pipelines, dynamic instanced quad buffers, immutable unit quad
// geometry, samplers, and lazily resident textures/SRBs.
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

  RenderReport renderTyped(QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *target,
                           const schema::NativeGame2dDocument &document,
                           const schema::NativeFrame2D &frame,
                           const std::shared_ptr<const RenderImages> &images,
                           const Scene2DSubmissionKey &submissionKey);

  // Opt-in editor overlays (grid, colliders, lights, cameras, selection,
  // gizmo). Default mask == OverlayNone adds zero vertices and zero draw calls.
  void setEditorOverlay(EditorOverlayState state);
  [[nodiscard]] const EditorOverlayState &editorOverlay() const;

  // Read-only diagnostic counters for tests and performance verification.
  [[nodiscard]] Scene2DStats stats() const;

private:
  RenderReport renderTypedImpl(QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *target,
                               const schema::NativeGame2dDocument &document,
                               const schema::NativeFrame2D &frame,
                               const std::shared_ptr<const RenderImages> &images,
                               const Scene2DSubmissionKey *submissionKey);

  struct State;
  std::unique_ptr<State> state_;
  EditorOverlayState overlay_;
};
} // namespace nodetool::game
