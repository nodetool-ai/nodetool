#pragma once
#include "NativeGameTypes.h"
#include "assets/PreparedAssets.h"
#include "core/Error.h"
#include "core/RuntimeTypes.h"
#include "render/EditorOverlayState.h"
#include "render/RenderProfile.h"
#include "render/Scene2D.h"
#include "render/Scene3D.h"
#include <QImage>
#include <QMutex>
#include <QPointer>
#include <QQuickRhiItem>
#include <QVector3D>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>

namespace nodetool::game {
// Thread-safe: latestTyped_ is guarded by mutex_.
// Sticky (non-destructive) single-slot mailbox: publishTyped() atomically
// replaces latestTyped_ with an immutable committed frame snapshot, and
// latestTyped() returns a shared reference to the current snapshot without
// clearing it (returning nullptr only before the first publishTyped() call).
// Simulation events are consumed by their own host channel and are never
// dropped by this mailbox.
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
  void clear() {
    std::scoped_lock lock(mutex_);
    latestTyped_.reset();
  }

private:
  mutable std::mutex mutex_;
  // Shared because simulation, GUI, and Qt RHI render threads hold immutable
  // frame snapshots concurrently across independent lifetimes.
  std::shared_ptr<const schema::NativeFrame> latestTyped_;
};

using RenderModels = std::map<std::string, std::shared_ptr<const PreparedModel>>;

// Thread affinity: Qt GUI thread only (pickBridge_ synchronizes pending GPU
// pick requests and cross-thread result delivery with GameViewportRenderer on
// the Qt RHI render thread).
class GameViewport : public QQuickRhiItem {
  Q_OBJECT
public:
  explicit GameViewport(QQuickItem *parent = nullptr);
  ~GameViewport() override;
  void setDocumentTyped(schema::NativeGameDocument document);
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
  static bool acceptsCameraLookTyped(const schema::NativeGameDocument &document);
  QString renderError() const { return error_; }
  const RenderReport &reportTyped() const { return typedReport_; }
  // Returns the authored action hit by the pointer. All HUD coordinates are
  // normalized, so capture and interactive input use the same layout.
  std::optional<std::string> actionAt(QPointF position) const;
  void setInputHandlerTyped(std::function<void(const TickInput &)> handler) {
    inputTyped_ = std::move(handler);
    if (!cameraLookInput()) {
      releaseLook();
    }
  }
  void setInputEnabled(bool enabled) {
    inputEnabled_ = enabled;
    if (!cameraLookInput()) {
      releaseLook();
    }
  }
  // Queues an asynchronous GPU entity pick at item-local logical coordinates
  // (x, y). Emits entityPicked(entityId) on the GUI thread when complete.
  Q_INVOKABLE void requestPick(float x, float y);
  // Queues a tagged asynchronous GPU entity pick at item-local logical
  // coordinates (x, y). Emits entityPickedTagged(requestId, entityId) on the
  // GUI thread when complete so callers can discard stale responses.
  Q_INVOKABLE void requestPickTagged(float x, float y, quint64 requestId);

  // Configures GPU editor overlays (grid, colliders, lights, cameras,
  // selection, gizmo). Default mask == OverlayNone skips all overlay rendering.
  void setEditorOverlay(const EditorOverlayState &state);
  [[nodiscard]] const EditorOverlayState &editorOverlay() const { return editorOverlay_; }

  // Configures scalable rendering quality profile (DesktopHigh, DesktopMedium,
  // MobileBaseline, MobileLow). Never alters simulation or physics state.
  void setRenderProfile(const RenderProfile &profile);
  void setRenderProfilePreset(RenderProfilePreset preset);
  [[nodiscard]] const RenderProfile &renderProfile() const noexcept { return renderProfile_; }

  // Explicit GPU suspension/resume lifecycle (mobile backgrounding, surface
  // loss, or context recreation). suspendGraphics() releases all QRhi buffers,
  // textures, pipelines, and targets on the render thread and halts presenting;
  // resumeGraphics() cleanly recreates GPU resources on the next frame.
  void suspendGraphics();
  void resumeGraphics();
  [[nodiscard]] bool isGraphicsSuspended() const noexcept { return graphicsSuspended_; }
  [[nodiscard]] std::uint64_t graphicsSuspendRevision() const noexcept {
    return graphicsSuspendRevision_;
  }
  [[nodiscard]] std::uint64_t graphicsResumeRevision() const noexcept {
    return graphicsResumeRevision_;
  }
  [[nodiscard]] std::uint64_t gpuRecreateCount() const noexcept { return gpuRecreateCount_; }
  [[nodiscard]] bool rendererHasGpuResources() const noexcept { return rendererHasGpuResources_; }

  // Clears pending frames, cached interpolation history, and queued GPU picks
  // across match epoch or scene transitions (MULTIPLAYER.md Decision D4).
  void resetPresentationState(std::uint32_t matchEpoch = 0);
  [[nodiscard]] std::uint64_t presentationResetRevision() const noexcept {
    return presentationResetRevision_;
  }
  [[nodiscard]] std::uint64_t rendererPresentationResets() const noexcept {
    return rendererPresentationResets_;
  }

  // Projects the selected entity's 3D/2D transform gizmo into item-local
  // logical coordinates and returns 1 (X), 2 (Y), 3 (Z), or 0 (none) within
  // hit threshold. Pure CPU math on GUI thread with zero GPU stalls.
  Q_INVOKABLE int hitTestGizmoAxis(float x, float y) const;

  // Read-only normalized 3D camera basis vectors for OrientationGizmo3D.
  // Returns default (1,0,0) / (0,1,0) / (0,0,-1) when no 3D camera is active.
  Q_INVOKABLE QVector3D cameraRightAxis() const;
  Q_INVOKABLE QVector3D cameraUpAxis() const;
  Q_INVOKABLE QVector3D cameraForwardAxis() const;

signals:
  void entityPicked(const QString &entityId);
  void entityPickedTagged(quint64 requestId, const QString &entityId);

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
  struct PickRequest {
    float x = 0.0F;
    float y = 0.0F;
    float itemWidth = 0.0F;
    float itemHeight = 0.0F;
    quint64 requestId = 0;
    bool tagged = false;
  };
  // Thread-safe: mutex guards viewport and pendingPicks across GUI and Qt RHI
  // render threads. Shared via std::shared_ptr because Qt Quick owns
  // GameViewportRenderer independently of GameViewport's GUI-thread lifetime.
  struct PickBridge {
    static constexpr std::size_t kMaxPendingPicks = 16;
    std::mutex mutex;
    GameViewport *viewport = nullptr;
    std::deque<PickRequest> pendingPicks;
  };
  std::shared_ptr<PickBridge> pickBridge_;
  schema::NativeGameDocument typedDocument_;
  std::uint64_t documentRevision_ = 0;
  std::shared_ptr<const RenderModels> models_;
  std::shared_ptr<const RenderImages> images_;
  std::shared_ptr<const RenderFonts> fonts_;
  // Shared with host/simulation producer across GUI and simulation threads.
  std::shared_ptr<FrameMailbox> mailbox_;
  std::uint64_t mailboxRevision_ = 0;
  EditorOverlayState editorOverlay_;
  RenderProfile renderProfile_ = makeRenderProfile(RenderProfilePreset::DesktopHigh);
  bool graphicsSuspended_ = false;
  std::uint64_t graphicsSuspendRevision_ = 0;
  std::uint64_t graphicsResumeRevision_ = 0;
  std::uint64_t gpuRecreateCount_ = 0;
  bool rendererHasGpuResources_ = false;
  std::uint64_t presentationResetRevision_ = 0;
  std::uint32_t presentationMatchEpoch_ = 0;
  std::uint64_t rendererPresentationResets_ = 0;
  QString error_;
  RenderReport typedReport_;
  std::function<void(const TickInput &)> inputTyped_;
  bool inputEnabled_ = true;
  bool lookDragging_ = false;
  QPointF previousPointer_;
  QPointer<QQuickWindow> capturedWindow_;
  bool acceptsInput() const;
  bool cameraLookInput() const;
  bool lookReleasedByUser_ = false;
  void captureLook();
  void releaseLook();
};
QImage paintHudTyped(const schema::NativeGameDocument &document, const schema::NativeFrame &frame,
                     QSize size);
} // namespace nodetool::game
