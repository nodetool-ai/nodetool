#pragma once

#include "canvas/CanvasItem.h"
#include "canvas/CanvasStyle.h"
#include "canvas/EditorCanvasScene.h"
#include <QColor>
#include <functional>

namespace nodetool::canvas {
class CanvasViewport;
class EditorCanvasScene;

// UI thread only. EditorScene::drawBackground in viewport coordinates: the
// canvas color, the crosses and the origin axes. The software renderer paints
// them as QtNodes does, once per view, and copies the damaged region from
// that image. The RHI renderer evaluates the exact scene lattice in a
// procedural fragment shader with zero texture uploads or period rounding.
// GraphCanvas owns the item, which borrows the viewport and keeps its own
// theme colors.
class GridItem final : public QQuickItem {
public:
  GridItem(const CanvasViewport &viewport, QQuickItem *parent);
  void setTheme(const CanvasTheme &theme);
  // Re-reads the viewport after a pan, zoom or resize.
  void sync();
  // Kept for callers that track zoom state; the shader grid is exact at every
  // zoom without a reduced-quality zoom mode.
  void setZooming(bool) {}
  // Texture rasters of the RHI grid (always 0 with the procedural shader).
  int rasterCount() const { return 0; }

protected:
  QSGNode *updatePaintNode(QSGNode *old, UpdatePaintNodeData *data) override;

private:
  const CanvasViewport &viewport_;
  QColor canvas_;
  QColor grid_;
  QColor axis_;
  double zoom_ = 1;
  QPoint scroll_;
  QSizeF viewportSize_;
  QPointF axisOrigin_;
};

// UI thread only. A foreground primitive and its tiles, owned by GraphCanvas.
class ForegroundItem final : public CanvasImageItem {
public:
  using Part = EditorCanvasScene::ForegroundPart;
  ForegroundItem(const EditorCanvasScene &scene, QQuickItem &parent);
  void setPart(Part part);
  const Part &part() const { return part_; }
  void paintRaster(QPainter &painter, double zoom) const override;

private:
  const EditorCanvasScene &scene_;
  Part part_{};
};

// UI thread only. The rubber band of QGraphicsView::RubberBandDrag in
// viewport coordinates: a translucent highlight with a darker edge, as
// QCommonStyle draws CE_RubberBand. GraphCanvas owns it as a visual child of
// its overlay layer.
class RubberBandItem final : public QQuickItem {
public:
  explicit RubberBandItem(QQuickItem *parent);
  void setBand(const QRect &rect);
  QRect band() const { return band_; }

protected:
  QSGNode *updatePaintNode(QSGNode *old, UpdatePaintNodeData *) override;

private:
  QRect band_;
};

} // namespace nodetool::canvas
