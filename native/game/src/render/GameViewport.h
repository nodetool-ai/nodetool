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
#include <QPointF>
#include <QPointer>
#include <QQuickRhiItem>
#include <QVector3D>
#include <atomic>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <utility>
#include <vector>

namespace nodetool::game {
// Thread-safe: latestTyped_, epochs, and generations are guarded by mutex_.
// Sticky (non-destructive) single-slot mailbox: publishTyped() atomically
// replaces latestTyped_ with an immutable committed frame snapshot and destroys
// the outgoing snapshot outside the lock. latestTyped() returns a shared
// reference to the current snapshot without clearing it (returning nullptr only
// before the first publishTyped() call). Simulation events are consumed by
// their own host channel and are never dropped by this mailbox.
class FrameMailbox {
public:
  struct LatestSnapshot {
    // Shared immutable snapshot held concurrently by simulation, GUI, and render threads.
    std::shared_ptr<const schema::NativeFrame> frame;
    std::uint64_t publicationSerial = 0;
  };

  static std::uint32_t inferredMatchEpoch(const schema::NativeFrame &frame) noexcept {
    std::int64_t generation = 0;
    if (const auto *f3 = std::get_if<schema::NativeFrame3D>(&frame)) {
      generation = f3->generation;
    } else if (const auto *f2 = std::get_if<schema::NativeFrame2D>(&frame)) {
      generation = f2->generation;
    }
    return generation > 0 ? static_cast<std::uint32_t>(generation) : 0U;
  }

  bool publishTyped(schema::NativeFrame frame) {
    const std::uint32_t epoch = inferredMatchEpoch(frame);
    return publishTyped(std::move(frame), epoch);
  }
  bool publishTyped(schema::NativeFrame frame, std::uint32_t matchEpoch) {
    auto value = std::make_shared<const schema::NativeFrame>(std::move(frame));
    return publishShared(std::move(value), matchEpoch);
  }
  bool publishShared(std::shared_ptr<const schema::NativeFrame> value,
                     std::uint32_t matchEpoch) {
    std::shared_ptr<const schema::NativeFrame> outgoing;
    {
      std::scoped_lock lock(mutex_);
      if (matchEpoch < minMatchEpoch_) {
        return false;
      }
      outgoing = std::exchange(latestTyped_, std::move(value));
      latestMatchEpoch_ = matchEpoch;
      const auto nextSerial = publicationSerial_.load(std::memory_order_relaxed) + 1U;
      publicationSerial_.store(nextSerial, std::memory_order_release);
    }
    // Destroy outgoing snapshot outside mutex_ to keep the critical section O(1).
    return true;
  }
  bool publishTypedForGeneration(schema::NativeFrame frame, std::uint64_t expectedResetGeneration,
                                 std::uint32_t matchEpoch = 0) {
    auto value = std::make_shared<const schema::NativeFrame>(std::move(frame));
    std::shared_ptr<const schema::NativeFrame> outgoing;
    {
      std::scoped_lock lock(mutex_);
      if (expectedResetGeneration != resetGeneration_ || matchEpoch < minMatchEpoch_) {
        return false;
      }
      outgoing = std::exchange(latestTyped_, std::move(value));
      latestMatchEpoch_ = matchEpoch;
      const auto nextSerial = publicationSerial_.load(std::memory_order_relaxed) + 1U;
      publicationSerial_.store(nextSerial, std::memory_order_release);
    }
    return true;
  }
  std::shared_ptr<const schema::NativeFrame> latestTyped(std::uint32_t minMatchEpoch = 0) const {
    std::scoped_lock lock(mutex_);
    if (!latestTyped_ || (minMatchEpoch > 0 && latestMatchEpoch_ < minMatchEpoch)) {
      return nullptr;
    }
    return latestTyped_;
  }
  [[nodiscard]] LatestSnapshot latestSnapshot(std::uint32_t minMatchEpoch = 0) const {
    std::scoped_lock lock(mutex_);
    const std::uint64_t serial = publicationSerial_.load(std::memory_order_relaxed);
    if (!latestTyped_ || (minMatchEpoch > 0 && latestMatchEpoch_ < minMatchEpoch)) {
      return {nullptr, serial};
    }
    return {latestTyped_, serial};
  }
  void clear() {
    std::shared_ptr<const schema::NativeFrame> outgoing;
    {
      std::scoped_lock lock(mutex_);
      outgoing = std::exchange(latestTyped_, nullptr);
      latestMatchEpoch_ = 0;
      ++resetGeneration_;
      const auto nextSerial = publicationSerial_.load(std::memory_order_relaxed) + 1U;
      publicationSerial_.store(nextSerial, std::memory_order_release);
    }
  }
  void resetForMatchEpoch(std::uint32_t matchEpoch) {
    std::shared_ptr<const schema::NativeFrame> outgoing;
    {
      std::scoped_lock lock(mutex_);
      outgoing = std::exchange(latestTyped_, nullptr);
      latestMatchEpoch_ = 0;
      minMatchEpoch_ = matchEpoch;
      ++resetGeneration_;
      const auto nextSerial = publicationSerial_.load(std::memory_order_relaxed) + 1U;
      publicationSerial_.store(nextSerial, std::memory_order_release);
    }
  }
  [[nodiscard]] std::uint32_t minimumMatchEpoch() const {
    std::scoped_lock lock(mutex_);
    return minMatchEpoch_;
  }
  [[nodiscard]] std::uint64_t resetGeneration() const {
    std::scoped_lock lock(mutex_);
    return resetGeneration_;
  }
  // Monotonically increasing serial bumped on every accepted publish, clear, or
  // epoch reset. Allows GUI timers to gate redraws without locking mutex_.
  [[nodiscard]] std::uint64_t publicationSerial() const noexcept {
    return publicationSerial_.load(std::memory_order_acquire);
  }

private:
  mutable std::mutex mutex_;
  // Shared because simulation, GUI, and Qt RHI render threads hold immutable
  // frame snapshots concurrently across independent lifetimes.
  std::shared_ptr<const schema::NativeFrame> latestTyped_;
  std::uint32_t minMatchEpoch_ = 0;
  std::uint32_t latestMatchEpoch_ = 0;
  std::uint64_t resetGeneration_ = 0;
  std::atomic<std::uint64_t> publicationSerial_{0};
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
  void setDocumentTyped(schema::NativeGameDocument document, bool resetPresentation = true);
  // Shares an immutable document snapshot between GUI and Qt RHI render threads
  // without deep copying during synchronize().
  void setDocumentTyped(std::shared_ptr<const schema::NativeGameDocument> document,
                        bool resetPresentation = true);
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
  [[nodiscard]] std::shared_ptr<const schema::NativeFrame> latestFrameShared() const;
  static bool acceptsCameraLookTyped(const schema::NativeGameDocument &document);
  QString renderError() const { return error_; }
  [[nodiscard]] bool isRetryingRenderError() const noexcept { return retryingRenderError_; }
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

  // Render-thread telemetry snapshots mirrored on synchronize() for deterministic tests.
  [[nodiscard]] bool fallback3dHasGpuResources() const noexcept {
    return fallback3dHasGpuResources_;
  }
  [[nodiscard]] std::uint64_t fallback3dPipelineBuilds() const noexcept {
    return fallback3dPipelineBuilds_;
  }
  [[nodiscard]] std::uint64_t fallback3dHudUploads() const noexcept {
    return fallback3dHudUploads_;
  }
  [[nodiscard]] std::uint64_t fallback3dStaticUploads() const noexcept {
    return fallback3dStaticUploads_;
  }
  [[nodiscard]] std::size_t fallback3dResidentTextures() const noexcept {
    return fallback3dResidentTextures_;
  }
  [[nodiscard]] std::uint64_t scene2dSubmissionCacheHits() const noexcept {
    return scene2dSubmissionCacheHits_;
  }
  [[nodiscard]] std::uint64_t documentSnapshotSyncCount() const noexcept {
    return documentSnapshotSyncCount_;
  }
  [[nodiscard]] std::uint64_t reportSyncCopies() const noexcept { return reportSyncCopies_; }
  [[nodiscard]] std::uint64_t transientRenderRetryCount() const noexcept {
    return transientRenderRetryCount_;
  }
  [[nodiscard]] const void *currentDocumentSnapshotIdentity() const noexcept {
    return typedDocument_.get();
  }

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
    std::uint64_t presentationResetRevision = 0;
    std::uint64_t documentRevision = 0;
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
  struct CameraBasisCache {
    std::uint64_t docRevision = 0;
    std::uint64_t docContentRevision = 0;
    std::uint64_t mailboxRevision = 0;
    std::uint64_t publicationSerial = 0;
    bool hasFrame = false;
    QVector3D right{1.0F, 0.0F, 0.0F};
    QVector3D up{0.0F, 1.0F, 0.0F};
    QVector3D forward{0.0F, 0.0F, -1.0F};
    bool valid = false;
  };
  struct GizmoHitCache {
    std::uint64_t docRevision = 0;
    std::uint64_t docContentRevision = 0;
    std::uint64_t mailboxRevision = 0;
    std::uint64_t publicationSerial = 0;
    bool hasFrame = false;
    std::string selectedEntityId;
    std::string transformTool;
    std::string coordinateSpace;
    float width = 0.0F;
    float height = 0.0F;
    double dpr = 1.0;
    bool valid = false;
    bool hasGeometry = false;
    bool isRotate = false;
    bool is2D = false;
    QPointF originScreen;
    std::array<std::optional<QPointF>, 3> axisTips;
    std::array<std::vector<std::optional<QPointF>>, 3> rotateRings;
  };

  void enqueuePickRequest(float x, float y, quint64 requestId, bool tagged);
  const CameraBasisCache &cachedCameraBasis() const;
  const GizmoHitCache &cachedGizmoHit() const;

  std::shared_ptr<PickBridge> pickBridge_;
  // Shared immutable document snapshot so GUI and Qt RHI render threads never
  // deep-copy NativeGameDocument during synchronize().
  std::shared_ptr<const schema::NativeGameDocument> typedDocument_;
  std::uint64_t documentRevision_ = 0;
  std::uint64_t documentContentRevision_ = 0;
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
  bool fallback3dHasGpuResources_ = false;
  std::uint64_t fallback3dPipelineBuilds_ = 0;
  std::uint64_t fallback3dHudUploads_ = 0;
  std::uint64_t fallback3dStaticUploads_ = 0;
  std::size_t fallback3dResidentTextures_ = 0;
  std::uint64_t scene2dSubmissionCacheHits_ = 0;
  std::uint64_t documentSnapshotSyncCount_ = 0;
  std::uint64_t reportSyncCopies_ = 0;
  std::uint64_t transientRenderRetryCount_ = 0;
  std::uint64_t presentationResetRevision_ = 0;
  std::uint32_t presentationMatchEpoch_ = 0;
  std::uint64_t rendererPresentationResets_ = 0;
  QString error_;
  bool retryingRenderError_ = false;
  RenderReport typedReport_;
  mutable CameraBasisCache cameraBasisCache_;
  mutable GizmoHitCache gizmoHitCache_;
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
