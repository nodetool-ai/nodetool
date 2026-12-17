#include "platform/android/AndroidGraphicsHost.h"

#include <algorithm>
#include <cmath>
#include <utility>

namespace nodetool::game::platform::android {

namespace {

constexpr std::uint64_t kVulkanMinRamMiB = 2048;
constexpr std::uint64_t kHighTierRamMiB = 4096;
constexpr int kVulkanMinAndroidApi = 28; // Android 9+ with stable Vulkan 1.1 drivers

// Default headless/prototype surface resource used when no external QRhi/Vulkan/GLES3
// backend factory is installed. Validates surface lifecycle and positive dimensions without
// creating an EGL surface, Vulkan swapchain, or rendering scene geometry.
// Thread affinity: owned and accessed exclusively under AndroidGraphicsHost::mutex_.
class DefaultPrototypeSurface final : public IGraphicsSurfaceResource {
public:
  explicit DefaultPrototypeSurface(GraphicsBackend backend) : backend_(backend) {}
  GraphicsBackend backend() const noexcept override { return backend_; }
  SurfacePresentStatus present(std::uint64_t frameTick, std::uint64_t surfaceGeneration,
                               const SurfaceDescriptor &descriptor) override {
    (void)frameTick;
    (void)surfaceGeneration;
    if (descriptor.widthPx <= 0 || descriptor.heightPx <= 0) {
      return SurfacePresentStatus::OutOfDate;
    }
    return SurfacePresentStatus::Ok;
  }

private:
  GraphicsBackend backend_ = GraphicsBackend::Unavailable;
};

double sanitizeNonNegative(double v) noexcept {
  return (std::isfinite(v) && v >= 0.0) ? v : 0.0;
}

} // namespace

GraphicsBackendSelection evaluateAndroidGraphicsPolicy(const AndroidGpuCapabilities &caps) {
  GraphicsBackendSelection out;

  const bool vulkanVersionOk =
      (caps.vulkanApiMajor > 1) || (caps.vulkanApiMajor == 1 && caps.vulkanApiMinor >= 1);
  const bool vulkanCapable = !caps.preferGles3Fallback && !caps.driverDenylisted &&
                             caps.androidApiLevel >= kVulkanMinAndroidApi &&
                             caps.vulkanLoaderAvailable && vulkanVersionOk &&
                             caps.vulkanSwapchainSupported && caps.vulkanHardwareLevelSupported &&
                             caps.deviceRamMiB >= kVulkanMinRamMiB;

  if (vulkanCapable) {
    out.backend = GraphicsBackend::Vulkan;
    const bool highTier = caps.deviceRamMiB >= kHighTierRamMiB;
    out.caps.maxShadowMapSize = highTier ? 2048 : 1024;
    out.caps.msaaSamples = highTier ? 4 : 2;
    out.caps.maxTextureSize = 4096;
    out.caps.renderScale = highTier ? 1.0f : 0.85f;
    out.caps.bloomEnabled = highTier;
    out.caps.gtaoEnabled = false;
    out.caps.gpuInstancingEnabled = true;
    out.caps.hdrOutputEnabled = true;
    out.reason = highTier ? "Selected Vulkan 1.1+ (standard mobile profile)"
                          : "Selected Vulkan 1.1+ (mid-memory mobile profile)";
    return out;
  }

  if (caps.gles3Supported) {
    out.backend = GraphicsBackend::Gles3;
    out.caps.maxShadowMapSize = 512;
    out.caps.msaaSamples = 1;
    out.caps.maxTextureSize = 2048;
    out.caps.renderScale = 0.75f;
    out.caps.bloomEnabled = false;
    out.caps.gtaoEnabled = false;
    out.caps.gpuInstancingEnabled = true;
    out.caps.hdrOutputEnabled = false;

    if (caps.preferGles3Fallback) {
      out.reason = "Fallback to GLES3: explicitly requested by policy";
    } else if (caps.driverDenylisted) {
      out.reason = "Fallback to GLES3: Vulkan GPU driver is denylisted";
    } else if (caps.androidApiLevel < kVulkanMinAndroidApi) {
      out.reason = "Fallback to GLES3: Android API level below Vulkan 1.1 baseline";
    } else if (!caps.vulkanLoaderAvailable || !vulkanVersionOk || !caps.vulkanSwapchainSupported ||
               !caps.vulkanHardwareLevelSupported) {
      out.reason = "Fallback to GLES3: device lacks required Vulkan 1.1 swapchain support";
    } else if (caps.deviceRamMiB < kVulkanMinRamMiB) {
      out.reason = "Fallback to GLES3: low-memory Android device profile (<2048 MiB RAM)";
    } else {
      out.reason = "Fallback to GLES3: Vulkan ineligible";
    }
    return out;
  }

  out.backend = GraphicsBackend::Unavailable;
  out.caps = GraphicsFeatureCaps{};
  out.caps.maxShadowMapSize = 0;
  out.caps.msaaSamples = 0;
  out.caps.maxTextureSize = 0;
  out.caps.renderScale = 0.0f;
  out.caps.bloomEnabled = false;
  out.caps.gtaoEnabled = false;
  out.caps.gpuInstancingEnabled = false;
  out.caps.hdrOutputEnabled = false;
  out.reason = "Neither Vulkan 1.1+ nor GLES3 is available on this Android device";
  return out;
}

AndroidGraphicsHost::AndroidGraphicsHost(const AndroidGpuCapabilities &caps,
                                         SurfaceFactory surfaceFactory)
    : selection_(evaluateAndroidGraphicsPolicy(caps)), surfaceFactory_(std::move(surfaceFactory)) {}

AndroidGraphicsHost::~AndroidGraphicsHost() {
  std::scoped_lock lock(mutex_);
  // Always destroy GPU surface resources BEFORE releasing ANativeWindow*.
  pendingFrame_.reset();
  destroySurfaceResourceLocked();
  window_.reset();
}

SurfaceDescriptor AndroidGraphicsHost::sanitizeDescriptor(const SurfaceDescriptor &input) {
  SurfaceDescriptor out = input;
  out.widthPx = std::max(0, input.widthPx);
  out.heightPx = std::max(0, input.heightPx);
  out.density = (std::isfinite(input.density) && input.density > 0.0f) ? input.density : 1.0f;
  out.safeArea.top = sanitizeNonNegative(input.safeArea.top);
  out.safeArea.right = sanitizeNonNegative(input.safeArea.right);
  out.safeArea.bottom = sanitizeNonNegative(input.safeArea.bottom);
  out.safeArea.left = sanitizeNonNegative(input.safeArea.left);
  return out;
}

void AndroidGraphicsHost::destroySurfaceResourceLocked() {
  activeResourceDescriptor_.reset();
  if (surfaceResource_) {
    surfaceResource_.reset();
    ++surfaceDestructions_;
  }
}

bool AndroidGraphicsHost::createSurfaceResourceLocked() {
  if (suspended_ || !window_ || selection_.backend == GraphicsBackend::Unavailable ||
      descriptor_.widthPx <= 0 || descriptor_.heightPx <= 0) {
    return false;
  }
  destroySurfaceResourceLocked();
  if (surfaceFactory_) {
    surfaceResource_ =
        surfaceFactory_(selection_.backend, window_.raw(), descriptor_, selection_.caps);
  } else {
    surfaceResource_ = std::make_unique<DefaultPrototypeSurface>(selection_.backend);
  }
  if (!surfaceResource_) {
    return false;
  }
  activeResourceDescriptor_ = descriptor_;
  ++surfaceGeneration_;
  ++surfaceCreations_;
  return true;
}

bool AndroidGraphicsHost::onSurfaceCreated(NativeWindowHandle window,
                                           const SurfaceDescriptor &descriptor) {
  std::scoped_lock lock(mutex_);
  // Tear down existing GPU swapchain before replacing ANativeWindow handle.
  destroySurfaceResourceLocked();
  pendingFrame_.reset();
  window_ = std::move(window);
  descriptor_ = sanitizeDescriptor(descriptor);
  if (suspended_) {
    return false;
  }
  return createSurfaceResourceLocked();
}

bool AndroidGraphicsHost::onSurfaceChanged(const SurfaceDescriptor &descriptor) {
  std::scoped_lock lock(mutex_);
  const SurfaceDescriptor sanitized = sanitizeDescriptor(descriptor);
  // Compare against the descriptor used to build the active GPU surface resource rather
  // than descriptor_, because onSafeAreaChanged() may already have updated descriptor_
  // before Android delivers surfaceChanged() for a 180-degree same-dimension rotation.
  const bool dimensionsOrOrientationChanged =
      !activeResourceDescriptor_.has_value() ||
      sanitized.widthPx != activeResourceDescriptor_->widthPx ||
      sanitized.heightPx != activeResourceDescriptor_->heightPx ||
      sanitized.orientation != activeResourceDescriptor_->orientation;
  descriptor_ = sanitized;
  if (suspended_ || !window_) {
    return false;
  }
  if (dimensionsOrOrientationChanged || !surfaceResource_) {
    pendingFrame_.reset();
    return createSurfaceResourceLocked();
  }
  return true;
}

void AndroidGraphicsHost::onSurfaceDestroyed() {
  std::scoped_lock lock(mutex_);
  pendingFrame_.reset();
  destroySurfaceResourceLocked();
  window_.reset();
}

void AndroidGraphicsHost::onSuspend() {
  std::scoped_lock lock(mutex_);
  suspended_ = true;
  pendingFrame_.reset();
  // Destroy swapchain/surface GPU resources on suspend; keep window handle only if Android
  // hasn't destroyed the SurfaceView yet so onResume can recreate the swapchain.
  destroySurfaceResourceLocked();
}

bool AndroidGraphicsHost::onResume() {
  std::scoped_lock lock(mutex_);
  suspended_ = false;
  pendingFrame_.reset();
  if (!window_) {
    return false;
  }
  return createSurfaceResourceLocked();
}

void AndroidGraphicsHost::onSafeAreaChanged(const schema::NativeGameUiFrameInsets &insets,
                                            DisplayOrientation orientation) {
  std::scoped_lock lock(mutex_);
  descriptor_.safeArea.top = sanitizeNonNegative(insets.top);
  descriptor_.safeArea.right = sanitizeNonNegative(insets.right);
  descriptor_.safeArea.bottom = sanitizeNonNegative(insets.bottom);
  descriptor_.safeArea.left = sanitizeNonNegative(insets.left);
  descriptor_.orientation = orientation;
}

bool AndroidGraphicsHost::onSwapchainOutOfDate() {
  std::scoped_lock lock(mutex_);
  pendingFrame_.reset();
  destroySurfaceResourceLocked();
  if (suspended_ || !window_) {
    return false;
  }
  const bool recreated = createSurfaceResourceLocked();
  if (recreated) {
    ++outOfDateRecreations_;
  }
  return recreated;
}

void AndroidGraphicsHost::publishFrame(std::uint64_t tick, std::uint64_t generation,
                                       std::uint32_t matchEpoch, schema::NativeFrame frame) {
  std::scoped_lock lock(mutex_);
  if (suspended_ || !surfaceResource_) {
    ++framesDroppedStale_;
    return;
  }
  PendingPresentationFrame queued;
  queued.tick = tick;
  queued.generation = generation;
  queued.matchEpoch = matchEpoch;
  queued.surfaceGeneration = surfaceGeneration_;
  queued.frame = std::move(frame);
  pendingFrame_ = std::move(queued);
}

void AndroidGraphicsHost::clearPendingFrames() {
  std::scoped_lock lock(mutex_);
  pendingFrame_.reset();
}

PresentOutcome AndroidGraphicsHost::presentLatestFrame() {
  std::scoped_lock lock(mutex_);
  if (suspended_) {
    pendingFrame_.reset();
    return PresentOutcome::SkippedSuspended;
  }
  if (!surfaceResource_) {
    return PresentOutcome::SkippedNoSurface;
  }
  if (!pendingFrame_.has_value()) {
    return PresentOutcome::SkippedNoFrame;
  }
  PendingPresentationFrame toPresent = std::move(*pendingFrame_);
  pendingFrame_.reset();
  if (toPresent.surfaceGeneration != surfaceGeneration_) {
    ++framesDroppedStale_;
    return PresentOutcome::SkippedStaleSurface;
  }

  const SurfacePresentStatus status =
      surfaceResource_->present(toPresent.tick, surfaceGeneration_, descriptor_);
  if (status == SurfacePresentStatus::Ok || status == SurfacePresentStatus::Suboptimal) {
    ++framesPresented_;
    return PresentOutcome::Presented;
  }

  // VK_ERROR_OUT_OF_DATE_KHR or device/surface loss: rebuild swapchain immediately if window live.
  destroySurfaceResourceLocked();
  if (createSurfaceResourceLocked()) {
    ++outOfDateRecreations_;
    return PresentOutcome::RecreatedAfterOutOfDate;
  }
  return PresentOutcome::SurfaceUnavailable;
}

AndroidGraphicsState AndroidGraphicsHost::state() const {
  std::scoped_lock lock(mutex_);
  AndroidGraphicsState out;
  out.activeBackend = selection_.backend;
  out.caps = selection_.caps;
  out.backendReason = selection_.reason;
  out.suspended = suspended_;
  out.hasWindow = static_cast<bool>(window_);
  out.surfaceReady = surfaceResource_ != nullptr;
  out.surfaceGeneration = surfaceGeneration_;
  out.surfaceCreations = surfaceCreations_;
  out.surfaceDestructions = surfaceDestructions_;
  out.outOfDateRecreations = outOfDateRecreations_;
  out.framesPresented = framesPresented_;
  out.framesDroppedStale = framesDroppedStale_;
  out.hasPendingFrame = pendingFrame_.has_value();
  out.descriptor = descriptor_;
  return out;
}

} // namespace nodetool::game::platform::android
