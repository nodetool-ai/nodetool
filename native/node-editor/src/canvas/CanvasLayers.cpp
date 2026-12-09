#include "canvas/CanvasLayers.h"

#include "canvas/CanvasViewport.h"
#include "canvas/EditorCanvasScene.h"
#include "graph/NodeLayout.h"
#include <QGuiApplication>
#include <QPainter>
#include <QPalette>
#include <QQuickWindow>
#include <QSGMaterial>
#include <QSGMaterialShader>
#include <QSGRectangleNode>
#include <QSGRenderNode>
#include <QSGRendererInterface>
#include <cmath>
#include <cstring>
#include <memory>

namespace nodetool::canvas {
namespace nm = node_metrics;

GridItem::GridItem(const CanvasViewport &viewport, QQuickItem *parent) : viewport_(viewport) {
  setParentItem(parent);
  setFlag(ItemHasContents, true);
}

void GridItem::setTheme(const CanvasTheme &theme) {
  canvas_ = theme.canvas;
  grid_ = theme.grid;
  axis_ = axisMarkerColor(theme.canvas.lightnessF() < .5);
  sync();
}

void GridItem::sync() {
  zoom_ = viewport_.zoom();
  scroll_ = viewport_.scroll();
  viewportSize_ = viewport_.size();
  axisOrigin_ = viewport_.mapFromSceneF(QPointF(0, 0));
  update();
}

namespace {
// Render thread only. The scene graph owns the node. It keeps copies of the
// colours and view values taken during sync and paints only the damaged clip
// directly onto the software backing store, avoiding a full-viewport cache
// allocation and blit on zoom and pan frames.
class SoftwareGridNode final : public QSGRenderNode {
public:
  explicit SoftwareGridNode(QQuickWindow &window) : window_(window) {}
  struct View {
    QColor canvas, grid, axis;
    double zoom;
    QPoint scroll;
    QSizeF size;
    bool operator==(const View &) const = default;
  };

  void sync(const View &view) {
    if (view == view_) { return; }
    view_ = view;
    markDirty(DirtyGeometry | DirtyMaterial);
  }
  QRectF rect() const override { return QRectF(QPointF(), view_.size); }
  RenderingFlags flags() const override { return BoundedRectRendering | OpaqueRendering; }
  void render(const RenderState *state) override {
    auto *painter = static_cast<QPainter *>(
        window_.rendererInterface()->getResource(&window_, QSGRendererInterface::PainterResource));
    if (!painter || !(view_.zoom > 0)) { return; }
    painter->save();
    const auto itemTransform = matrix()->toTransform();
    const auto itemBounds = itemTransform.mapRect(QRectF(QPointF(), view_.size));
    if (const auto *clip = state->clipRegion()) {
      painter->setClipRegion(*clip, Qt::ReplaceClip);
      painter->setClipRect(itemBounds, Qt::IntersectClip);
    } else {
      painter->setClipRect(itemBounds, Qt::ReplaceClip);
    }
    painter->setOpacity(inheritedOpacity());
    const QPointF scroll(view_.scroll);
    const auto viewTransform =
        QTransform(view_.zoom, 0, 0, view_.zoom, -scroll.x(), -scroll.y()) * itemTransform;
    const auto inverse = viewTransform.inverted();
    const QRectF exposed(scroll / view_.zoom, view_.size / view_.zoom);
    painter->setTransform(viewTransform);
    if (const auto *clip = state->clipRegion(); clip && !clip->isEmpty()) {
      for (const QRect &rect : *clip) {
        const auto damaged = QRectF(rect).intersected(itemBounds);
        if (damaged.isEmpty()) { continue; }
        paintGrid(*painter, exposed, inverse.mapRect(damaged), view_.zoom, view_.canvas, view_.grid, view_.axis);
      }
    } else {
      paintGrid(*painter, exposed, exposed, view_.zoom, view_.canvas, view_.grid, view_.axis);
    }
    painter->restore();
  }

private:
  QQuickWindow &window_;
  View view_{};
};

// Render thread only. Procedural RHI grid material: evaluates exact scene
// coordinates in the fragment shader with zero texture uploads or period
// rounding, so zooming never causes the grid to drift or jump.
struct GridUniforms {
  float canvasColor[4]{};
  float gridColor[4]{};
  float originDev[2]{};
  float periodDev = 25.0f;
  float halfArmDev = 1.5f;
  float dpr = 1.0f;
  bool operator==(const GridUniforms &) const = default;
};

class GridMaterial;

class GridShader final : public QSGMaterialShader {
public:
  GridShader() {
    setShaderFileName(VertexStage, QStringLiteral(":/nodetool/nodeeditor/shaders/grid.vert.qsb"));
    setShaderFileName(FragmentStage, QStringLiteral(":/nodetool/nodeeditor/shaders/grid.frag.qsb"));
  }

  bool updateUniformData(RenderState &state, QSGMaterial *newMaterial, QSGMaterial *) override;
};

class GridMaterial final : public QSGMaterial {
public:
  GridUniforms uniforms{};

  QSGMaterialType *type() const override {
    static QSGMaterialType tag; // immutable identity tag per Qt QSGMaterial contract
    return &tag;
  }

  QSGMaterialShader *createShader(QSGRendererInterface::RenderMode) const override {
    // Qt Quick takes ownership of the shader (QSGMaterial::createShader contract).
    return std::make_unique<GridShader>().release();
  }

  int compare(const QSGMaterial *other) const override {
    const auto *rhs = static_cast<const GridMaterial *>(other);
    const auto cmp = [](float a, float b) { return a < b ? -1 : (a > b ? 1 : 0); };
    for (int i = 0; i < 4; ++i) {
      if (const int c = cmp(uniforms.canvasColor[i], rhs->uniforms.canvasColor[i])) { return c; }
      if (const int c = cmp(uniforms.gridColor[i], rhs->uniforms.gridColor[i])) { return c; }
    }
    for (int i = 0; i < 2; ++i) {
      if (const int c = cmp(uniforms.originDev[i], rhs->uniforms.originDev[i])) { return c; }
    }
    if (const int c = cmp(uniforms.periodDev, rhs->uniforms.periodDev)) { return c; }
    if (const int c = cmp(uniforms.halfArmDev, rhs->uniforms.halfArmDev)) { return c; }
    return cmp(uniforms.dpr, rhs->uniforms.dpr);
  }
};

bool GridShader::updateUniformData(RenderState &state, QSGMaterial *newMaterial, QSGMaterial *) {
  const auto *material = static_cast<const GridMaterial *>(newMaterial);
  const GridUniforms &u = material->uniforms;
  QByteArray *buffer = state.uniformData();
  if (!buffer || buffer->size() < 120) { return false; }
  // std140 layout matching grid.vert / grid.frag:
  //   0: mat4 qt_Matrix (64)
  //  64: vec4 canvasColor (16)
  //  80: vec4 gridColor (16)
  //  96: vec2 originDev (8)
  // 104: float periodDev (4)
  // 108: float halfArmDev (4)
  // 112: float dpr (4)
  // 116: float qt_Opacity (4)
  if (state.isMatrixDirty()) {
    const QMatrix4x4 matrix = state.combinedMatrix();
    std::memcpy(buffer->data(), matrix.constData(), 64);
  }
  std::memcpy(buffer->data() + 64, u.canvasColor, 16);
  std::memcpy(buffer->data() + 80, u.gridColor, 16);
  std::memcpy(buffer->data() + 96, u.originDev, 8);
  std::memcpy(buffer->data() + 104, &u.periodDev, 4);
  std::memcpy(buffer->data() + 108, &u.halfArmDev, 4);
  std::memcpy(buffer->data() + 112, &u.dpr, 4);
  const float opacity = state.opacity();
  std::memcpy(buffer->data() + 116, &opacity, 4);
  return true;
}

// Render thread only. The scene graph owns the node, which embeds its quad
// geometry and procedural GridMaterial.
class ShaderGridNode final : public QSGGeometryNode {
public:
  ShaderGridNode() {
    setGeometry(&geometry_);
    setMaterial(&material_);
  }

  void sync(const QRectF &bounds, const GridUniforms &uniforms) {
    if (bounds_ != bounds) {
      // Pass item-local logical coordinates as texCoord so batching never
      // alters vLocalPos in the vertex shader.
      QSGGeometry::updateTexturedRectGeometry(&geometry_, bounds, bounds);
      bounds_ = bounds;
      markDirty(DirtyGeometry);
    }
    if (!(material_.uniforms == uniforms)) {
      material_.uniforms = uniforms;
      markDirty(DirtyMaterial);
    }
  }

private:
  QSGGeometry geometry_{QSGGeometry::defaultAttributes_TexturedPoint2D(), 4};
  GridMaterial material_;
  QRectF bounds_;
};
} // namespace

QSGNode *GridItem::updatePaintNode(QSGNode *old, UpdatePaintNodeData *) {
  auto root = std::unique_ptr<QSGNode>(old);
  auto *view = window();
  if (!view || !canvas_.isValid()) { return nullptr; }
  const bool software = view->rendererInterface()->graphicsApi() == QSGRendererInterface::Software;
  const QRectF bounds(QPointF(), viewportSize_);
  if (software) {
    if (!root) {
      root = std::make_unique<QSGNode>();
      root->appendChildNode(std::make_unique<SoftwareGridNode>(*view).release());
    }
    static_cast<SoftwareGridNode *>(root->firstChild())->sync({canvas_, grid_, axis_, zoom_, scroll_, viewportSize_});
    return root.release();
  }
  const double dpr = view->effectiveDevicePixelRatio();
  const double gap = gridGap(zoom_);
  const double period = std::max(1.0, gap * zoom_ * dpr);
  // Wrap scroll offset modulo period in 64-bit double precision so the shader
  // receives a small [0, period) phase and retains sub-pixel accuracy at any
  // pan distance or zoom level.
  const auto wrapPhase = [period](double value) {
    const double mod = std::fmod(value, period);
    return mod < 0.0 ? mod + period : mod;
  };
  GridUniforms uniforms{};
  uniforms.canvasColor[0] = float(canvas_.redF());
  uniforms.canvasColor[1] = float(canvas_.greenF());
  uniforms.canvasColor[2] = float(canvas_.blueF());
  uniforms.canvasColor[3] = 1.0f;
  uniforms.gridColor[0] = float(grid_.redF());
  uniforms.gridColor[1] = float(grid_.greenF());
  uniforms.gridColor[2] = float(grid_.blueF());
  uniforms.gridColor[3] = float(grid_.alphaF());
  uniforms.originDev[0] = float(wrapPhase(double(scroll_.x()) * dpr));
  uniforms.originDev[1] = float(wrapPhase(double(scroll_.y()) * dpr));
  uniforms.periodDev = float(period);
  uniforms.halfArmDev = float((nm::gridCross * 0.5) * zoom_ * dpr);
  uniforms.dpr = float(dpr);
  if (!root) {
    root = std::make_unique<QSGNode>();
    root->appendChildNode(std::make_unique<ShaderGridNode>().release());
    root->appendChildNode(view->createRectangleNode());
    root->appendChildNode(view->createRectangleNode());
  }
  static_cast<ShaderGridNode *>(root->firstChild())->sync(bounds, uniforms);
  // Origin axes (web AxisMarker.tsx): 1 device-pixel lines from (0, 0) running
  // 80000 screen pixels right and down, matching paintGrid's cosmetic pen.
  const double pixel = 1.0 / dpr;
  const double axisX0 = std::floor(axisOrigin_.x() * dpr) / dpr;
  const double axisY0 = std::floor(axisOrigin_.y() * dpr) / dpr;
  const auto horizontal = QRectF(axisX0, axisY0, axisMarkerLength, pixel).intersected(bounds);
  const auto vertical = QRectF(axisX0, axisY0, pixel, axisMarkerLength).intersected(bounds);
  auto *axisX = static_cast<QSGRectangleNode *>(root->childAtIndex(1));
  auto *axisY = static_cast<QSGRectangleNode *>(root->childAtIndex(2));
  axisX->setRect(horizontal);
  axisY->setRect(vertical);
  axisX->setColor(axis_);
  axisY->setColor(axis_);
  return root.release();
}

ForegroundItem::ForegroundItem(const EditorCanvasScene &scene, QQuickItem &parent)
    : CanvasImageItem(&parent), scene_(scene) {}

void ForegroundItem::setPart(Part part) {
  if (part_ == part) { return; }
  setPosition(part.origin);
  part_ = std::move(part);
  invalidateImage();
}

void ForegroundItem::paintRaster(QPainter &painter, double) const { scene_.paintForegroundPart(painter, part_); }

RubberBandItem::RubberBandItem(QQuickItem *parent) {
  setParentItem(parent);
  setFlag(ItemHasContents, true);
}

void RubberBandItem::setBand(const QRect &rect) {
  if (band_ == rect) { return; }
  band_ = rect;
  update();
}

QSGNode *RubberBandItem::updatePaintNode(QSGNode *old, UpdatePaintNodeData *) {
  if (band_.isNull() || !window()) {
    delete old;
    return nullptr;
  }
  auto *root = old;
  if (!root) {
    root = new QSGNode;
    for (int i = 0; i < 5; ++i) { root->appendChildNode(window()->createRectangleNode()); }
  }
  // QCommonStyle CE_RubberBand: a dimmed highlight inside a darker highlight edge.
  const auto highlight = QGuiApplication::palette().color(QPalette::Active, QPalette::Highlight);
  QColor dim(std::min(highlight.red() / 2 + 110, 255), std::min(highlight.green() / 2 + 110, 255),
             std::min(highlight.blue() / 2 + 110, 255), 80);
  const auto edge = highlight.darker(120);
  const QRectF rect(band_);
  const QRectF parts[] = {rect.adjusted(1, 1, -1, -1), QRectF(rect.left(), rect.top(), rect.width(), 1),
                          QRectF(rect.left(), rect.bottom(), rect.width(), 1), QRectF(rect.left(), rect.top(), 1, rect.height()),
                          QRectF(rect.right(), rect.top(), 1, rect.height())};
  for (int i = 0; i < 5; ++i) {
    auto *node = static_cast<QSGRectangleNode *>(root->childAtIndex(i));
    node->setRect(parts[i]);
    node->setColor(i == 0 ? dim : edge);
  }
  return root;
}

} // namespace nodetool::canvas
