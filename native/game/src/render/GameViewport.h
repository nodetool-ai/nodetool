#pragma once
#include "NativeGameTypes.h"
#include "assets/PreparedAssets.h"
#include "core/RuntimeTypes.h"
#include "document/Schema.h"
#include "render/Scene2D.h"
#include "render/Scene3D.h"
#include <QImage>
#include <QMutex>
#include <QPointer>
#include <QQuickRhiItem>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>

namespace nodetool::game {
// A single immutable committed frame replaces the previous one. Simulation
// events are consumed by their own host channel and are never dropped by this
// mailbox.
class FrameMailbox {
public:
  void publishTyped(schema::NativeFrame frame) {
    auto value = std::make_shared<const schema::NativeFrame>(std::move(frame));
    std::scoped_lock lock(mutex_);
    latestTyped_ = std::move(value);
  }
  std::shared_ptr<const schema::NativeFrame> latestTyped() const {
    std::scoped_lock lock(mutex_);
    return latestTyped_;
  }
  // Legacy JSON boundary wrappers (kept for EditorController until Wave 3B).
  void publish(Json frame);
  std::shared_ptr<const Json> latest() const;

private:
  mutable std::mutex mutex_;
  std::shared_ptr<const schema::NativeFrame> latestTyped_;
};

using RenderModels =
    std::map<std::string, std::shared_ptr<const PreparedModel>>;
class GameViewport : public QQuickRhiItem {
  Q_OBJECT
public:
  explicit GameViewport(QQuickItem *parent = nullptr);
  ~GameViewport() override;
  void setDocumentTyped(schema::NativeGameDocument document);
  void setDocument(Json document);
  void setModels(std::shared_ptr<const RenderModels> models) {
    models_ = std::move(models);
    update();
  }
  void setImages(std::shared_ptr<const RenderImages> images) {
    images_ = std::move(images);
    update();
  }
  void setFonts(std::shared_ptr<const RenderFonts> fonts) {
    fonts_ = std::move(fonts);
    update();
  }
  void setMailbox(std::shared_ptr<FrameMailbox> mailbox);
  std::optional<schema::NativeFrame> frameTyped() const;
  Json frame() const;
  static bool acceptsCameraLookTyped(const schema::NativeGameDocument &document);
  static bool acceptsCameraLook(const Json &document);
  QString renderError() const { return error_; }
  const RenderReport &reportTyped() const { return typedReport_; }
  Json report() const;
  // Returns the authored action hit by the pointer. All HUD coordinates are
  // normalized, so capture and interactive input use the same layout.
  std::optional<std::string> actionAt(QPointF position) const;
  void setInputHandlerTyped(std::function<void(const TickInput &)> handler) {
    inputTyped_ = std::move(handler);
  }
  void setInputHandler(std::function<void(const Json &)> handler);

protected:
  QQuickRhiItemRenderer *createRenderer() override;
  void mousePressEvent(QMouseEvent *event) override;
  void mouseMoveEvent(QMouseEvent *event) override;
  void mouseReleaseEvent(QMouseEvent *event) override;
  bool eventFilter(QObject *watched, QEvent *event) override;
  void hoverMoveEvent(QHoverEvent *event) override;
  void keyPressEvent(QKeyEvent *event) override;
  void keyReleaseEvent(QKeyEvent *event) override;

private:
  friend class GameViewportRenderer;
  schema::NativeGameDocument typedDocument_;
  std::uint64_t documentRevision_ = 0;
  std::shared_ptr<const RenderModels> models_;
  std::shared_ptr<const RenderImages> images_;
  std::shared_ptr<const RenderFonts> fonts_;
  std::shared_ptr<FrameMailbox> mailbox_;
  QString error_;
  RenderReport typedReport_;
  std::function<void(const TickInput &)> inputTyped_;
  bool lookDragging_ = false;
  QPointF previousPointer_;
  QPointer<QQuickWindow> capturedWindow_;
  bool cameraLookInput() const;
  bool lookReleasedByUser_ = false;
  void captureLook();
  void releaseLook();
};
QImage paintHudTyped(const schema::NativeGameDocument &document,
                     const schema::NativeFrame &frame, QSize size);
QImage paintHud(const Json &document, const Json &frame, QSize size);
} // namespace nodetool::game
