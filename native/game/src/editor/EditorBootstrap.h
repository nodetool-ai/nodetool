#pragma once
#include "EditorController.h"
#include <QImage>
#include <QQmlApplicationEngine>
#include <QQmlEngine>
#include <QQuickItem>
#include <QQuickWindow>
#include <QSize>
#include <memory>

class QRhi;
class QRhiRenderBuffer;
class QRhiRenderPassDescriptor;
class QRhiTexture;
class QRhiTextureRenderTarget;
class QQuickRenderControl;
class QVulkanInstance;

namespace nodetool::game {

// Registers all NodeTool.Game C++ QML types idempotently for both the
// standalone game-editor executable and QML-based editor test hosts.
void registerGameEditorTypes();

// Configures initial properties and loads the shared NodeTool.GameEditor root
// window. Returns true when at least one root object was created.
bool loadGameEditorWindow(QQmlApplicationEngine &engine, EditorController &controller);

// Instantiates EditorContent.qml with the given controller and parents it to
// window.contentItem(), sized to window.size() and tracking resizes.
// Lifetime: the returned item must be destroyed before both engine and window.
std::unique_ptr<QQuickItem> loadGameEditorContent(QQmlEngine &engine, QQuickWindow &window,
                                                  EditorController &controller);

// Thread affinity: Qt GUI thread only (drives QQuickRenderControl synchronously
// against a real QRhi Metal/Vulkan/OpenGL backend with no visible desktop window).
class OffscreenRenderHost {
public:
  OffscreenRenderHost();
  ~OffscreenRenderHost();
  OffscreenRenderHost(const OffscreenRenderHost &) = delete;
  OffscreenRenderHost &operator=(const OffscreenRenderHost &) = delete;

  bool initialize(QSize size, QVulkanInstance *vulkan = nullptr);
  void shutdown();

  QQuickWindow *window() const { return window_.get(); }
  QQuickRenderControl *renderControl() const { return control_.get(); }
  QRhi *rhi() const;
  QSize size() const { return size_; }

  void renderFrame();
  QImage grabImage();

private:
  bool createRenderTarget(QSize size);
  void releaseRenderTarget();

  std::unique_ptr<QQuickRenderControl> control_;
  std::unique_ptr<QQuickWindow> window_;
  std::unique_ptr<QRhiTexture> colorTexture_;
  std::unique_ptr<QRhiRenderBuffer> depthStencil_;
  std::unique_ptr<QRhiTextureRenderTarget> renderTarget_;
  std::unique_ptr<QRhiRenderPassDescriptor> renderPassDesc_;
  QSize size_;
  bool initialized_ = false;
};

} // namespace nodetool::game
