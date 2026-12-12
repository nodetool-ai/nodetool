#pragma once
#include "NativeGameTypes.h"
#include "render/EditorOverlayState.h"
#include <QMatrix4x4>
#include <QSize>
#include <QVector3D>
#include <map>
#include <memory>
#include <optional>
#include <rhi/qrhi.h>
#include <string>
#include <vector>

namespace nodetool::game {

struct EditorOverlayVertex3D {
  float x = 0.0F;
  float y = 0.0F;
  float z = 0.0F;
  float r = 1.0F;
  float g = 1.0F;
  float b = 1.0F;
  float a = 1.0F;
};
static_assert(sizeof(EditorOverlayVertex3D) == 28);

struct EditorOverlayGeometry3D {
  std::vector<EditorOverlayVertex3D> worldLines;
  std::vector<EditorOverlayVertex3D> gizmoLines;

  [[nodiscard]] bool empty() const noexcept { return worldLines.empty() && gizmoLines.empty(); }
};

struct EditorGizmoBasis3D {
  QVector3D origin;
  QVector3D axisX{1.0F, 0.0F, 0.0F};
  QVector3D axisY{0.0F, 1.0F, 0.0F};
  QVector3D axisZ{0.0F, 0.0F, 1.0F};
  float scale = 1.0F;
};

// Thread affinity: Qt RHI render thread only (buildGeometry and
// computeGizmoBasis are pure CPU math safe to call from any thread).
// Owns QRhi line pipelines, uniform buffer, and dynamic line vertex buffer for
// 3D editor overlays (grid, colliders, lights, cameras, selection, and gizmo).
class EditorOverlayPass3D {
public:
  EditorOverlayPass3D();
  ~EditorOverlayPass3D();
  EditorOverlayPass3D(const EditorOverlayPass3D &) = delete;
  EditorOverlayPass3D &operator=(const EditorOverlayPass3D &) = delete;

  [[nodiscard]] static std::optional<EditorGizmoBasis3D>
  computeGizmoBasis(const schema::NativeFrame3D &frame, const EditorOverlayState &overlay,
                    const QVector3D &cameraPosition);

  [[nodiscard]] static EditorOverlayGeometry3D
  buildGeometry(const schema::NativeGame3dDocument &document, const schema::NativeFrame3D &frame,
                const EditorOverlayState &overlay, const QVector3D &cameraPosition);

  // Builds overlay geometry, ensures QRhi pipelines compatible with `output`,
  // and stages dynamic buffer updates into `update`. Must be called before
  // cb->beginPass(output, ...). Returns true when recordDraw() should run.
  [[nodiscard]] bool prepare(QRhi *rhi, QRhiRenderTarget *output, QRhiResourceUpdateBatch *update,
                             const QMatrix4x4 &viewProjection, const QVector3D &cameraPosition,
                             const schema::NativeGame3dDocument &document,
                             const schema::NativeFrame3D &frame, const EditorOverlayState &overlay,
                             bool targetHasDepth);

  // Same as prepare() with world matrices the caller already resolved from
  // `frame` (Scene3D's DecalTransforms3D, which uses the same hierarchy rules
  // for valid hierarchies), so the overlay does not resolve them again.
  // Unchanged world lines (grid, colliders, lights, cameras, selection) are
  // not staged again when only the camera or gizmo changed. That relies on
  // the caller submitting `update`: if a batch from this call is released
  // without submission, call invalidateUploadCache() before the next prepare.
  [[nodiscard]] bool prepare(QRhi *rhi, QRhiRenderTarget *output, QRhiResourceUpdateBatch *update,
                             const QMatrix4x4 &viewProjection, const QVector3D &cameraPosition,
                             const schema::NativeFrame3D &frame, const EditorOverlayState &overlay,
                             bool targetHasDepth,
                             const std::map<std::string, QMatrix4x4> &worldTransforms);

  // Forces the next prepare() to stage every overlay vertex again.
  void invalidateUploadCache();

  // Records overlay draw calls inside an active render pass on `output`.
  void recordDraw(QRhiCommandBuffer *cb, QSize viewportSize) const;

  void releaseResources();

private:
  struct State;
  std::unique_ptr<State> state_;
};

} // namespace nodetool::game
