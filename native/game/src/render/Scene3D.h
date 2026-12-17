#pragma once
#include "NativeGameTypes.h"
#include "assets/PreparedAssets.h"
#include "core/Error.h"
#include "core/RuntimeTypes.h"
#include "render/EditorOverlayState.h"
#include "render/Hud3D.h"
#include "render/RenderProfile.h"
#include "render/Scene2D.h"
#include <QSize>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <rhi/qrhi.h>
#include <string>

namespace nodetool::game {
using SceneModels3D = std::map<std::string, std::shared_ptr<const PreparedModel>>;
// Thread affinity: Qt RHI render thread only.
// Opt-in linear-HDR scene renderer coordinating ShadowPass3D, Prepass3D,
// ForwardPbrPass3D, Sky3D, Decals3D, Effects3D, PostFX3D, and HUD blitting.
// Simulation supplies committed world poses; all GPU caches and presentation
// targets live on the Qt render thread.
class Scene3D {
public:
  Scene3D();
  ~Scene3D();
  Scene3D(const Scene3D &) = delete;
  Scene3D &operator=(const Scene3D &) = delete;

  RenderReport renderTyped(QRhi *rhi, QRhiCommandBuffer *cb, QRhiRenderTarget *output,
                           const schema::NativeGame3dDocument &document,
                           const schema::NativeFrame3D &frame,
                           const std::shared_ptr<const SceneModels3D> &models,
                           const std::shared_ptr<const RenderImages> &images,
                           const std::shared_ptr<const RenderFonts> &fonts);

  // Opt-in R32_UINT entity-ID prepass + readback during renderTyped().
  // Disabled by default so gameplay frames pay zero extra picking overhead.
  void setEntityPickingEnabled(bool enabled);
  [[nodiscard]] bool entityPickingEnabled() const;

  // Opt-in horizon-based GTAO + 5x5 bilateral denoise pass modulating ambient
  // and IBL indirect lighting. Disabled by default so existing material parity
  // baselines remain bit-identical via a 1x1 white fallback texture.
  void setGtaoEnabled(bool enabled);
  [[nodiscard]] bool gtaoEnabled() const;

  // Opt-in editor wireframe/gizmo overlay pass. Default mask == OverlayNone
  // skips overlay preparation and drawing with zero overhead.
  void setEditorOverlay(EditorOverlayState state);
  [[nodiscard]] const EditorOverlayState &editorOverlay() const;

  // Scalable rendering profile (DesktopHigh, DesktopMedium, MobileBaseline,
  // MobileLow) controlling shadow ceilings, post-processing features, dynamic
  // resolution scaling, and GPU resource budgets. Never affects simulation.
  void setRenderProfile(RenderProfile profile);
  void setRenderProfilePreset(RenderProfilePreset preset);
  [[nodiscard]] const RenderProfile &renderProfile() const noexcept;
  [[nodiscard]] float activeResolutionScale() const noexcept;
  [[nodiscard]] QSize activeRenderSize() const noexcept;

  // Feeds an observed GPU/frame duration (ms) into the profile's dynamic
  // resolution controller. No-op when dynamicResolutionEnabled is false.
  void recordGpuFrameTimeMs(double frameTimeMs) noexcept;

  // Releases all QRhi buffers, textures, samplers, pipelines, render targets,
  // and sub-pass GPU state on the Qt RHI render thread (e.g. mobile background
  // / surface loss). Preserves profile and toggle configuration so the next
  // renderTyped() cleanly recreates every GPU resource.
  void suspendGpuResources();

  // Clears transient frame-local presentation state (cached pick readbacks,
  // dynamic meshes, animation cursors, last-render cache) across match epoch
  // or scene transitions without tearing down static GPU pipelines.
  void clearTransientPresentationState();

  [[nodiscard]] bool hasGpuResources() const noexcept;
  [[nodiscard]] bool hasForwardLinearDepth() const noexcept;
  [[nodiscard]] std::uint64_t gpuSuspendCount() const noexcept;
  [[nodiscard]] std::uint64_t gpuRecreateCount() const noexcept;
  [[nodiscard]] std::size_t inFlightPickReadbackCount() const noexcept;

  // Reads the entity ID at top-left viewport coordinates (pixelX, pixelY) from
  // the most recently completed entity-ID prepass readback.
  [[nodiscard]] std::optional<std::string> pickEntityId(int pixelX, int pixelY) const;

  // On-demand GPU entity picking at top-left viewport coordinates
  // (pixelX, pixelY). Runs an offscreen Prepass3D frame and synchronous
  // readback without executing PBR lighting or PostFX.
  [[nodiscard]] std::optional<std::string>
  pickEntity(QRhi *rhi, QSize viewportSize, const schema::NativeGame3dDocument &document,
             const schema::NativeFrame3D &frame, const std::shared_ptr<const SceneModels3D> &models,
             const std::shared_ptr<const RenderImages> &images, int pixelX, int pixelY);

  // Records an in-frame Prepass3D + async GPU readback onto an active command
  // buffer (when rhi->isRecordingFrame() is true). Invokes onResult on the Qt
  // RHI render thread once the readback completes.
  void requestPickInFrame(QRhi *rhi, QRhiCommandBuffer *cb, QSize viewportSize,
                          const schema::NativeGame3dDocument &document,
                          const schema::NativeFrame3D &frame,
                          const std::shared_ptr<const SceneModels3D> &models,
                          const std::shared_ptr<const RenderImages> &images, int pixelX, int pixelY,
                          std::function<void(std::optional<std::string>)> onResult);

private:
  struct State;
  struct PendingPickHolder;
  void cancelPendingPicks(bool flushRhiIfIdle) noexcept;

  std::unique_ptr<State> state_;
  // Lazily allocated isolated state used when an in-frame pick misses
  // state_->lastRenderCache while the command buffer is actively recording, so
  // primary frame GPU resources (skin palettes, dynamic buffers, caches) are
  // never overwritten or destroyed mid-frame.
  std::unique_ptr<State> pickState_;
  // Shared ownership is required so QRhiReadbackResult::completed callbacks
  // capture a weak_ptr to the holder (never raw `this`) and retain in-flight
  // readback result storage across presentation resets and GPU suspension.
  // Declared after state_ and pickState_ so ~Scene3D() flushes and releases
  // pending readbacks before destroying GPU textures.
  std::shared_ptr<PendingPickHolder> pendingPicks_;
  RenderProfile profile_ = makeRenderProfile(RenderProfilePreset::DesktopHigh);
  DynamicResolutionController dynamicResolution_{profile_};
  bool entityPickingEnabled_ = false;
  bool gtaoEnabled_ = false;
  EditorOverlayState overlay_;
  int pickFingerprintWindow_ = 0;
  std::uint64_t gpuSuspendCount_ = 0;
  std::uint64_t gpuRecreateCount_ = 0;
};
} // namespace nodetool::game
