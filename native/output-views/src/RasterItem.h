#pragma once

#include <QImage>
#include <QQuickItem>
#include <QQuickWindow>
#include <QSGImageNode>
#include <QtQmlIntegration/qqmlintegration.h>

namespace nodetool::outputviews {

// Shows an image that the subclass draws. The image is drawn once per change of
// content, size or pixel ratio, and the scene graph then reuses its texture.
// The GUI thread draws in updatePolish. updatePaintNode runs while the GUI thread
// is blocked and uploads the image. The scene graph owns the node, and the node
// owns its texture.
class RasterItem : public QQuickItem {
  Q_OBJECT
  QML_ANONYMOUS
protected:
  explicit RasterItem(QQuickItem *parent) : QQuickItem(parent) { setFlag(ItemHasContents); }

  // Draws the item at size() logical pixels. A null image shows nothing.
  virtual QImage rasterize(qreal devicePixelRatio) = 0;

  void requestRaster() {
    dirty_ = true;
    polish();
  }

  void updatePolish() override {
    if (!dirty_ || !window()) { return; }
    dirty_ = false;
    image_ = width() > 1.0 && height() > 1.0 ? rasterize(window()->effectiveDevicePixelRatio()) : QImage();
    imageChanged_ = true;
    update();
  }

  void geometryChange(const QRectF &newGeometry, const QRectF &oldGeometry) override {
    QQuickItem::geometryChange(newGeometry, oldGeometry);
    if (newGeometry.size() != oldGeometry.size()) { requestRaster(); }
  }

  void itemChange(ItemChange change, const ItemChangeData &data) override {
    if (change == ItemDevicePixelRatioHasChanged || change == ItemSceneChange) { requestRaster(); }
    QQuickItem::itemChange(change, data);
  }

  QSGNode *updatePaintNode(QSGNode *old, UpdatePaintNodeData *) override {
    if (image_.isNull()) {
      delete old; // NOLINT(cppcoreguidelines-owning-memory): updatePaintNode hands the item its old scene graph node
      return nullptr;
    }
    auto *node = static_cast<QSGImageNode *>(old);
    if (!node) {
      node = window()->createImageNode();
      node->setOwnsTexture(true);
      node->setFiltering(QSGTexture::Linear);
      imageChanged_ = true;
    }
    if (imageChanged_) {
      node->setTexture(window()->createTextureFromImage(image_));
      imageChanged_ = false;
    }
    node->setRect(boundingRect());
    node->setSourceRect(QRectF(QPointF(0, 0), QSizeF(image_.size())));
    return node;
  }

private:
  QImage image_;
  bool dirty_ = true;
  bool imageChanged_ = false;
};

} // namespace nodetool::outputviews
