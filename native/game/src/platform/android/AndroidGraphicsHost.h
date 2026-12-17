#pragma once
// Thread affinity: thread-safe handoff via `mutex_` between the Android UI
// thread (SurfaceHolder callbacks, orientation/insets, pause/resume) and the
// render/frame thread (presentLatestFrame, swapchain recreation). GPU surface
// resources are uniquely owned and destroyed synchronously before any native
// window handle is released.

#include "NativeGameTypes.h"
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>

namespace nodetool::game::platform::android {

enum class GraphicsBackend : std::uint8_t {
  Unavailable = 0,
  Vulkan = 1,
  Gles3 = 2,
};

enum class DisplayOrientation : std::uint8_t {
  Portrait = 0,           // Surface.ROTATION_0
  LandscapeLeft = 1,      // Surface.ROTATION_90
  PortraitUpsideDown = 2, // Surface.ROTATION_180
  LandscapeRight = 3,     // Surface.ROTATION_270
};

struct AndroidGpuCapabilities {
  int androidApiLevel = 29;
  bool vulkanLoaderAvailable = true;
  int vulkanApiMajor = 1;
  int vulkanApiMinor = 1;
  bool vulkanSwapchainSupported = true;
  bool vulkanHardwareLevelSupported = true;
  bool gles3Supported = true;
  std::uint64_t deviceRamMiB = 4096;
  bool driverDenylisted = false;
  bool preferGles3Fallback = false;
  std::string gpuRendererName;
};

struct GraphicsFeatureCaps {
  int maxShadowMapSize = 1024;
  int msaaSamples = 2;
  int maxTextureSize = 4096;
  float renderScale = 1.0f;
  bool bloomEnabled = true;
  bool gtaoEnabled = false;
  bool gpuInstancingEnabled = true;
  bool hdrOutputEnabled = true;
};

struct GraphicsBackendSelection {
  GraphicsBackend backend = GraphicsBackend::Unavailable;
  GraphicsFeatureCaps caps{};
  std::string reason;
};

struct SurfaceDescriptor {
  int widthPx = 0;
  int heightPx = 0;
  float density = 1.0f;
  DisplayOrientation orientation = DisplayOrientation::Portrait;
  schema::NativeGameUiFrameInsets safeArea{};
  bool operator==(const SurfaceDescriptor &) const = default;
};

// RAII wrapper around Android ANativeWindow* (or opaque host test window token).
// On Android, the default releaser calls ANativeWindow_release.
// Thread affinity: moved into AndroidGraphicsHost and destroyed under mutex_.
class NativeWindowHandle {
public:
  using Releaser = void (*)(void *) noexcept;

  NativeWindowHandle() noexcept = default;
  NativeWindowHandle(void *rawWindow, Releaser releaser) noexcept
      : raw_(rawWindow), releaser_(releaser) {}
  ~NativeWindowHandle() { reset(); }

  NativeWindowHandle(const NativeWindowHandle &) = delete;
  NativeWindowHandle &operator=(const NativeWindowHandle &) = delete;

  NativeWindowHandle(NativeWindowHandle &&other) noexcept
      : raw_(other.raw_), releaser_(other.releaser_) {
    other.raw_ = nullptr;
    other.releaser_ = nullptr;
  }

  NativeWindowHandle &operator=(NativeWindowHandle &&other) noexcept {
    if (this != &other) {
      reset();
      raw_ = other.raw_;
      releaser_ = other.releaser_;
      other.raw_ = nullptr;
      other.releaser_ = nullptr;
    }
    return *this;
  }

  void reset() noexcept {
    if (raw_ != nullptr && releaser_ != nullptr) {
      releaser_(raw_);
    }
    raw_ = nullptr;
    releaser_ = nullptr;
  }

  void *raw() const noexcept { return raw_; }
  explicit operator bool() const noexcept { return raw_ != nullptr; }

private:
  void *raw_ = nullptr;
  Releaser releaser_ = nullptr;
};

enum class SurfacePresentStatus : std::uint8_t {
  Ok = 0,
  Suboptimal = 1,
  OutOfDate = 2, // Maps to VK_ERROR_OUT_OF_DATE_KHR or EGL_BAD_SURFACE
  DeviceLost = 3,
};

// Abstract RAII GPU surface/swapchain resource (Vulkan VkSurfaceKHR+VkSwapchainKHR /
// QRhi swapchain or EGLSurface for GLES3). Must release GPU objects in destructor.
// Thread affinity: owned and destroyed exclusively under AndroidGraphicsHost::mutex_.
class IGraphicsSurfaceResource {
public:
  virtual ~IGraphicsSurfaceResource() = default;
  virtual GraphicsBackend backend() const noexcept = 0;
  virtual SurfacePresentStatus present(std::uint64_t frameTick,
                                       std::uint64_t surfaceGeneration,
                                       const SurfaceDescriptor &descriptor) = 0;
};

struct PendingPresentationFrame {
  std::uint64_t tick = 0;
  std::uint64_t generation = 0;
  std::uint32_t matchEpoch = 0;
  std::uint64_t surfaceGeneration = 0;
  schema::NativeFrame frame;
};

enum class PresentOutcome : std::uint8_t {
  Presented = 0,
  SkippedSuspended = 1,
  SkippedNoSurface = 2,
  SkippedNoFrame = 3,
  SkippedStaleSurface = 4,
  RecreatedAfterOutOfDate = 5,
  SurfaceUnavailable = 6,
};

struct AndroidGraphicsState {
  GraphicsBackend activeBackend = GraphicsBackend::Unavailable;
  GraphicsFeatureCaps caps{};
  std::string backendReason;
  bool suspended = false;
  bool hasWindow = false;
  bool surfaceReady = false;
  std::uint64_t surfaceGeneration = 0;
  std::uint64_t surfaceCreations = 0;
  std::uint64_t surfaceDestructions = 0;
  std::uint64_t outOfDateRecreations = 0;
  std::uint64_t framesPresented = 0;
  std::uint64_t framesDroppedStale = 0;
  bool hasPendingFrame = false;
  SurfaceDescriptor descriptor{};
};

// Pure policy evaluator selecting Vulkan 1.1+ when supported or GLES3 fallback
// with documented mobile feature caps.
GraphicsBackendSelection evaluateAndroidGraphicsPolicy(const AndroidGpuCapabilities &caps);

// Thread affinity: thread-safe (synchronized via `mutex_`).
class AndroidGraphicsHost {
public:
  using SurfaceFactory = std::function<std::unique_ptr<IGraphicsSurfaceResource>(
      GraphicsBackend backend, void *nativeWindow, const SurfaceDescriptor &descriptor,
      const GraphicsFeatureCaps &caps)>;

  explicit AndroidGraphicsHost(const AndroidGpuCapabilities &caps = {},
                               SurfaceFactory surfaceFactory = {});
  ~AndroidGraphicsHost();

  AndroidGraphicsHost(const AndroidGraphicsHost &) = delete;
  AndroidGraphicsHost &operator=(const AndroidGraphicsHost &) = delete;

  const GraphicsBackendSelection &backendSelection() const noexcept { return selection_; }

  // Android UI thread lifecycle hooks.
  bool onSurfaceCreated(NativeWindowHandle window, const SurfaceDescriptor &descriptor);
  bool onSurfaceChanged(const SurfaceDescriptor &descriptor);
  void onSurfaceDestroyed();
  void onSuspend();
  bool onResume();
  void onSafeAreaChanged(const schema::NativeGameUiFrameInsets &insets,
                         DisplayOrientation orientation);

  // Explicit swapchain invalidation hook (e.g. VK_ERROR_OUT_OF_DATE_KHR).
  bool onSwapchainOutOfDate();

  // Simulation thread publishes the latest completed immutable frame into a single-slot mailbox.
  void publishFrame(std::uint64_t tick, std::uint64_t generation, std::uint32_t matchEpoch,
                    schema::NativeFrame frame);
  void clearPendingFrames();

  // Render/frame loop presents the latest queued frame when surface is live and foregrounded.
  PresentOutcome presentLatestFrame();

  AndroidGraphicsState state() const;

private:
  void destroySurfaceResourceLocked();
  bool createSurfaceResourceLocked();
  static SurfaceDescriptor sanitizeDescriptor(const SurfaceDescriptor &input);

  GraphicsBackendSelection selection_;
  SurfaceFactory surfaceFactory_;

  mutable std::mutex mutex_; // Guards window handle, GPU surface resource, and frame mailbox.
  bool suspended_ = false;
  NativeWindowHandle window_;
  SurfaceDescriptor descriptor_{};
  std::optional<SurfaceDescriptor> activeResourceDescriptor_;
  std::unique_ptr<IGraphicsSurfaceResource> surfaceResource_;
  std::optional<PendingPresentationFrame> pendingFrame_;

  std::uint64_t surfaceGeneration_ = 0;
  std::uint64_t surfaceCreations_ = 0;
  std::uint64_t surfaceDestructions_ = 0;
  std::uint64_t outOfDateRecreations_ = 0;
  std::uint64_t framesPresented_ = 0;
  std::uint64_t framesDroppedStale_ = 0;
};

} // namespace nodetool::game::platform::android
