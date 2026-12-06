#include "VideoFrameView.h"
#include <QImage>
#include <QPainter>
#include <QVideoFrame>
#include <algorithm>
namespace nodetool::outputviews {
VideoFrameView::VideoFrameView(QQuickItem *parent) : QQuickPaintedItem(parent) {
  connect(&sink_, &QVideoSink::videoFrameChanged, this, [this] {
    frame_ = sink_.videoFrame().toImage();
    update();
    emit frameChanged();
  });
}
void VideoFrameView::clearFrame() {
  sink_.setVideoFrame({});
  if (!frame_.isNull()) { frame_ = {}; update(); emit frameChanged(); }
}
void VideoFrameView::paint(QPainter *painter) {
  if (frame_.isNull()) { return; }
  auto size = QSizeF(frame_.size());
  size.scale(boundingRect().size(), Qt::KeepAspectRatio);
  const QRectF target(QPointF((width() - size.width()) / 2, (height() - size.height()) / 2), size);
  painter->setRenderHint(QPainter::SmoothPixmapTransform);
  painter->drawImage(target, frame_);
}
ImageThumbnail::ImageThumbnail(QQuickItem *parent) : QQuickPaintedItem(parent) {
  connect(this, &QQuickItem::widthChanged, this, [this] { update(); });
  connect(this, &QQuickItem::heightChanged, this, [this] { update(); });
}
void ImageThumbnail::setImage(const QImage &image) {
  if (image.cacheKey() == image_.cacheKey()) { return; }
  image_ = image;
  emit imageChanged();
  update();
}
void ImageThumbnail::paint(QPainter *painter) {
  if (image_.isNull() || width() <= 0 || height() <= 0) { return; }
  const auto box = boundingRect();
  const auto scale = std::max(box.width() / image_.width(), box.height() / image_.height());
  QSizeF shown(image_.width() * scale, image_.height() * scale);
  QRectF target(box.center() - QPointF(shown.width() / 2, shown.height() / 2), shown);
  painter->setRenderHint(QPainter::SmoothPixmapTransform);
  painter->setClipRect(box);
  painter->drawImage(target, image_);
}
}

